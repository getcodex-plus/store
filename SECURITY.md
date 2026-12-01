# 安全说明

## 报告漏洞

请勿在公开 Issue、PR 或附件中披露漏洞利用细节、真实凭证或客户数据。

- 优先使用 [GitHub 私密漏洞报告入口](https://github.com/getcodex-plus/store/security/advisories/new)；如入口不可用，请通过仓库维护者公开联系方式索取私下报告渠道（本项目未公布独立安全邮箱）。
- 请提供受影响版本/提交 SHA、最小复现步骤、预期影响及可选修复建议，仅附模拟账号与脱敏日志。
- 当前未建立多分支安全维护周期，修复版本与升级步骤将在对应 Release 说明。

## 部署安全边界

- 生产环境必须启用 `APP_MODE=live` 与 HTTPS；`APP_MODE=demo` 仅限本地演示。
- 应用端口仅对反向代理/网关开放；网关须解析代理链并将 `X-Forwarded-For` 覆盖为单个客户端 IP。
- 将 `ENCRYPTION_KEY`、`BETTER_AUTH_SECRET` 和 OPAQUE 密钥与数据库分开备份，切勿在升级或重启时替换。
- 支付或上游履约结果不明时，先核对流水与原单，不要盲目重试或重复退款。

完整部署要求见 [部署与接入](docs/deployment.md)。
