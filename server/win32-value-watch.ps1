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
    // Cover validators that briefly publish the requested value while Chromium's
    // renderer and Windows accessibility provider catch up.
    const int SettleMs = 1500;
    const int NotificationQuietMs = 150;
    const int MaxSettleMs = SettleMs + 3 * NotificationQuietMs;
    const int PollMs = 50;

    readonly string expected;
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly object gate = new object();
    bool sawDifferent;
    bool sawMatch;
    bool reverted;
    bool armed;
    long matchNotificationAt = -1;
    long textNotificationAt = -1;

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

    void Observe(string value, bool notification)
    {
        lock (gate)
        {
            if (!armed) return;
            if (value == null)
            {
                if (notification && expected.Length == 0) textNotificationAt = clock.ElapsedMilliseconds;
                return;
            }
            if (value != expected)
            {
                if (sawMatch) reverted = true;
                sawDifferent = true;
            }
            else if (sawDifferent)
            {
                sawMatch = true;
                if (notification) matchNotificationAt = clock.ElapsedMilliseconds;
            }
        }
    }

    void OnChanged(object sender, AutomationPropertyChangedEventArgs args)
    {
        Observe(args.NewValue as string, true);
    }

    void OnTextChanged(object sender, AutomationEventArgs args)
    {
        lock (gate)
        {
            if (armed) textNotificationAt = clock.ElapsedMilliseconds;
        }
    }

    // Chromium can omit the empty Value on a clear. A text notification and an
    // actual empty ValuePattern read together provide evidence that it cleared.
    long ConfirmationTime(string current)
    {
        return expected.Length == 0 && sawDifferent && current == expected
            ? Math.Max(matchNotificationAt, textNotificationAt) : matchNotificationAt;
    }

    string Verify(AutomationElement field, long hwnd, int pid, int[] id, Task<string> finish)
    {
        long finishAt = -1;
        while (true)
        {
            var current = ReadValue(field);
            Observe(current, false);
            var now = clock.ElapsedMilliseconds;
            if (finishAt < 0 && finish.IsCompleted)
            {
                if (finish.Result != "verify") return "unconfirmed";
                finishAt = now;
            }

            long notificationAt;
            lock (gate)
            {
                if (reverted) return "reverted";
                notificationAt = ConfirmationTime(current);
            }
            if (finishAt >= 0 && now - finishAt >= SettleMs)
            {
                // Chromium publishes renderer text-field changes as Value notifications.
                // Read the exact field again only after a post-write notification and
                // the observation window. A stream of matching reads can all be stale.
                if (notificationAt < 0) return current != null && current != expected ? "different" : "unconfirmed";
                if (now - finishAt >= MaxSettleMs) return "unconfirmed";
                if (now - notificationAt >= NotificationQuietMs)
                {
                    var finalField = FindField(hwnd, pid, id);
                    var finalValue = finalField == null ? null : ReadValue(finalField);
                    Observe(finalValue, false);
                    lock (gate)
                    {
                        if (reverted) return "reverted";
                        if (ConfirmationTime(finalValue) == notificationAt)
                            return finalValue == expected ? "confirmed" : "unconfirmed";
                    }
                }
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
        AutomationEventHandler textHandler = null;
        try
        {
            if (expected.Length == 0)
            {
                textHandler = watch.OnTextChanged;
                Automation.AddAutomationEventHandler(TextPattern.TextChangedEvent, field, TreeScope.Element, textHandler);
            }
            var finish = Task.Run(() => Console.ReadLine());
            var initial = ReadValue(field);
            lock (watch.gate)
            {
                watch.sawDifferent = initial != null && initial != expected;
                watch.armed = true;
            }
            Console.WriteLine("ready");
            return watch.Verify(field, hwnd, pid, id, finish);
        }
        finally
        {
            Automation.RemoveAutomationPropertyChangedEventHandler(field, handler);
            if (textHandler != null)
                Automation.RemoveAutomationEventHandler(TextPattern.TextChangedEvent, field, textHandler);
        }
    }
}
'@

$expected = ConvertFrom-Json -InputObject $env:PAOTUI_UIA_EXPECTED
[ValueWatch]::Run([Int64]$env:PAOTUI_UIA_WINDOW_ID, [int]$env:PAOTUI_UIA_OWNER_PID, [int[]]($env:PAOTUI_UIA_RUNTIME_ID.Split(',')), $expected)
