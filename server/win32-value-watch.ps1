$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
Add-Type -ReferencedAssemblies @(
    [System.Windows.Automation.Automation].Assembly.Location,
    [System.Windows.Automation.ValuePatternIdentifiers].Assembly.Location,
    [System.Windows.Rect].Assembly.Location,
    'System.Core.dll'
) -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Automation;

public sealed class ValueWatch
{
    const int ObservationMs = 1500;
    const int PollMs = 50;

    readonly string expected;
    readonly object gate = new object();
    bool sawDifferent;
    bool sawMatch;
    bool reverted;
    bool armed;

    ValueWatch(string expected) { this.expected = expected; }

    static AutomationElement FindField(long hwnd, int pid, int[] id)
    {
        var root = AutomationElement.FromHandle(new IntPtr(hwnd));
        if (root == null || root.Current.ProcessId != pid) return null;
        var condition = new PropertyCondition(AutomationElement.RuntimeIdProperty, id);
        var field = root.FindFirst(TreeScope.Subtree, condition);
        if (field == null || !field.GetRuntimeId().SequenceEqual(id)) return null;
        return object.Equals(field.GetCurrentPropertyValue(AutomationElement.IsPasswordProperty, true), false)
            ? field : null;
    }

    static string ReadValue(AutomationElement field)
    {
        return field.GetCurrentPropertyValue(ValuePattern.ValueProperty, true) as string;
    }

    void Observe(string value)
    {
        if (value == null) return;
        lock (gate)
        {
            if (!armed) return;
            if (value != expected)
            {
                if (sawMatch) reverted = true;
                sawDifferent = true;
            }
            else if (sawDifferent)
            {
                sawMatch = true;
            }
        }
    }

    void OnChanged(object sender, AutomationPropertyChangedEventArgs args)
    {
        Observe(args.NewValue as string);
    }

    string ReadOutcome(AutomationElement field, Task<string> finish)
    {
        var clock = Stopwatch.StartNew();
        long finishAt = -1;
        while (true)
        {
            var current = ReadValue(field);
            Observe(current);
            var now = clock.ElapsedMilliseconds;
            if (finishAt < 0 && finish.IsCompleted)
            {
                if (finish.Result != "verify") return "unconfirmed";
                finishAt = now;
            }

            lock (gate)
            {
                if (reverted) return "reverted";
                // Native UIA reads Chromium's browser-process cache even when the
                // renderer is stalled. Matching observations can predate a reversion.
                if (finishAt >= 0 && now - finishAt >= ObservationMs)
                    return current != null && current != expected ? "different" : "unconfirmed";
            }
            Thread.Sleep(PollMs);
        }
    }

    public static string Run(long hwnd, int pid, int[] id, string expected)
    {
        var field = FindField(hwnd, pid, id);
        if (field == null) return "unconfirmed";
        var watch = new ValueWatch(expected);
        AutomationPropertyChangedEventHandler handler = watch.OnChanged;
        Automation.AddAutomationPropertyChangedEventHandler(field, TreeScope.Element, handler, ValuePattern.ValueProperty);
        try
        {
            var finish = Task.Run(() => Console.ReadLine());
            var initial = ReadValue(field);
            lock (watch.gate)
            {
                watch.sawDifferent = initial != null && initial != expected;
                watch.armed = true;
            }
            Console.WriteLine("ready");
            return watch.ReadOutcome(field, finish);
        }
        finally
        {
            Automation.RemoveAutomationPropertyChangedEventHandler(field, handler);
        }
    }
}
'@

$expected = ConvertFrom-Json -InputObject $env:PAOTUI_UIA_EXPECTED
[ValueWatch]::Run([Int64]$env:PAOTUI_UIA_WINDOW_ID, [int]$env:PAOTUI_UIA_OWNER_PID, [int[]]($env:PAOTUI_UIA_RUNTIME_ID.Split(',')), $expected)
