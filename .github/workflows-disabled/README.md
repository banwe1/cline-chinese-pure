# 已禁用的上游 GitHub Actions 工作流

本仓库是 `cline-chinese纯净版` 的个人定制发布仓库，默认不启用上游 CI。

这些文件从 `.github/workflows/` 移到这里，是为了在不配置上游 Actions secrets 的情况下发布源码和安装包。需要恢复 CI 时，可把本目录下的文件移回 `.github/workflows/`，并配置对应 secrets。

本仓库现已通过 `.github/workflows/build-vsix.yml` 运行独立构建：在 `master` 分支推送、PR 和手动触发时执行类型检查、单元测试、扩展打包，并上传 VSIX artifact；该工作流不发布到 Marketplace。
