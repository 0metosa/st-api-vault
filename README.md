# 小钥匙 · OpenCode Go 适配版

本项目由 [0metosa](https://github.com/0metosa) 基于 [z7371982-ui 的小钥匙（st-api-vault）](https://github.com/z7371982-ui/st-api-vault) v0.2.20 修改，基线为 [514c619](https://github.com/z7371982-ui/st-api-vault/commit/514c619012a8b2bac617f56bf632bd61d52a4b86)。原插件作者为 **z7371982-ui**。这是独立维护的非官方分支。

[下载 v0.2.20-go.1 安装包](https://github.com/0metosa/st-api-vault/releases/download/v0.2.20-go.1/st-api-vault-0.2.20-go.1.zip) · [查看与原版的差异](https://github.com/0metosa/st-api-vault/compare/514c619...main)

## 本分支的改动

- 在新建配置中加入 OpenCode Go 预设，保留原版多密钥管理、插件填入与同步功能。
- 分开显示公开模型列表和密钥验证结果。验证会发送一条固定的编程问题并消耗少量额度。
- 为支持的 Go 聊天请求补充会话标识，在 TauriTavern 中通过内置代理转发。已提供会话标识的请求会保留原值。
- 增加接口匹配、会话隔离、请求头合并和其他地址原样放行的测试。

## 安装

首次安装时，在酒馆「安装扩展」中粘贴下方地址，然后重载酒馆。

```text
https://github.com/0metosa/st-api-vault
```

已有原版时请先备份扩展和酒馆设置。两个版本使用同一目录名和设置，请勿同时加载。手动覆盖原版目录后，原有 Git 更新来源可能仍指向上游，后续更新可能覆盖适配内容。

## 使用

1. 新建 → 使用 OpenCode Go。自动选择聊天补全、自定义端点及 https://opencode.ai/inference/go/openai/v1 。
2. 点「管理」填写 Go 密钥，完成后点「连接」。公开模型列表无需密钥，能取得列表并不能证明订阅可用。
3. 选择聊天模型，例如 deepseek-v4.1-flash。点「验证 Go 密钥」会发送一道固定的 JavaScript 算术题，使用少量额度，不含聊天记录。
4. 按原版流程保存。点目标插件的地址或密钥框，利用钥匙按钮选中该配置。也能按原版流程应用到酒馆自定义聊天补全。
5. 原版的设置及导出备份可能包含明文密钥，请勿公开。Go 面向编程代理，具体使用条件见 https://opencode.ai/docs/console/go/ 。

## 适配范围

对同页面 fetch 发往官方 Go Chat Completions 的请求补充会话标识，保留现有标识，按当前酒馆聊天区分会话。TauriTavern 直连请求经内置 /proxy/ 发送。对酒馆自定义聊天补全的标准 JSON 请求，向 custom_include_headers 补充会话标识，最终依赖后端支持该字段。独立网络层、iframe、XHR、其他协议未覆盖。插件不自动代理普通服务商的地址。

Android TauriTavern 2.5.1 实测通过公开列表、密钥验证和流式请求。酒馆后端的自定义头合并仅做自动化测试。未内置任何密钥。

