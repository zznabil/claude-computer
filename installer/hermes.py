from pathlib import Path


def register(ctx):
    ctx.register_skill("paotui", Path(__file__).parent / "skills" / "paotui" / "SKILL.md")
