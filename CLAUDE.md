# CLAUDE.md

请先阅读仓库根目录的 [AGENTS.md](AGENTS.md) 与 [DEVELOP.md](DEVELOP.md)。

在 Claude Code 中使用本仓库内置的 `pstack` 技能（位于 `.claude/skills/`）时，每次会话请先阅读一次 [.claude/docs/harness/claude-code.md](.claude/docs/harness/claude-code.md) 完成 Cursor → Claude Code 名称映射。

核心常用技能入口：
- 工程编排主入口：`.claude/skills/poteto-mode/SKILL.md`
- 项目实机验证（内环举证）：`.claude/skills/verify-dianping/SKILL.md`
- 生成/重建验证技能：`.claude/skills/create-verification-skill/SKILL.md`
- 验证地图巡检与自进化（外环）：`.claude/skills/maintain-verification-skill/SKILL.md`
- 架构设计 / 破坏性审查 / 性能核验：`architect`、`interrogate`、`blast-radius`、`benchmark-checklist`、`tdd`
