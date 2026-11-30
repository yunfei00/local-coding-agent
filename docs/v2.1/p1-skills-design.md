# P1 Skills 原生迁移

旧 #39 manager 使用 .agent/skills 和 .agents/skills，禁用列表仅由旧 Python manager 读取，不能视为 OpenCode 禁用机制。旧 frontmatter 是有限解析器；安装、更新、备份存在目标父目录重解析点及竞争风险，不能直接照搬。静态审计规则仅供提示，不构成安全保证。

新增独立 fixture scripts/validation/opencode/skills-fixture/.opencode/skills/lca-validation/SKILL.md，候选目录尚待固定 v2.2.6 实测。验收必须记录原生发现、技能工具调用及返回 marker，不能仅凭模型回答判定。先验证原生配置和权限，再迁移管理界面。禁止旧 Agent fallback。

状态：fixture 已提交，原生运行尚未验证。
