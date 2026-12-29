# Tronergy：用于 USDT（TRC-20）转账的 TRON 能量 API 和 SDK

[English](README.md) | 简体中文 | [Русский](README.ru.md)

付款前租用 TRON 能量，或者从没有 TRX 的钱包转出 USDT。这里有 JavaScript、Python 和 PHP 的官方 SDK、n8n 节点、LangChain 工具、[OpenAPI 文件](openapi/openapi.json)和 [Postman 集合](postman/tronergy.postman_collection.json)。网站：https://tronergy.io/zh/ 。中文文档：https://docs.tronergy.io/zh/docs/quickstart

**2026 年 12 月，一笔 USDT 转账需要多少能量：** 接收地址已有 USDT 时需要 64,285，没有 USDT 时需要 130,285。在我们的 API 里对应订购 65,000 或 131,000。没有能量的钱包，会按 100 sun 的单价燃烧 6.4285 或 13.0285 TRX，带宽最多再燃烧 0.345 TRX。如果钱包已经有足够的可用能量，就不会为能量燃烧 TRX，也不需要我们。`npx tron-usdt-fee 接收地址` 会在公共 TRON 节点上模拟你的转账，所以这个能量数字不是我们给出的。

## 不用密钥，先查价格

```sh
curl "https://apiv2.tronergy.io/api/relayer_tron/public/rate?energy=65000"
```

这个请求免费，不会下单。`priceTrx` 是 `quotedAt` 那一刻租用 65,000 能量 1 小时的价格，不包含带宽和地址激活。想在编辑器里比较两种数量、查看近 48 小时的价格，打开 [pricing.http](examples/http-requests/pricing.http)。有了 API 密钥，充值之前就可以查询[完整估算](https://docs.tronergy.io/docs/api/estimate)（英文）。

## 不注册账户订购能量，也可以在 AI 对话里完成

只转一笔时，不需要账户、API 密钥或安装任何包。用自己的钱包付一笔 TRX，就能买到能量。

| 在哪里 | 怎么做 |
| --- | --- |
| 支持 MCP 的 AI 对话 | 接入 `https://docs.tronergy.io/mcp`，不用登录。工具 `create_energy_order` 接收两个地址，选择数量，创建未付款的订单，并返回准确金额、收款地址、剩余时间和付款页面。之后用 `get_energy_order` 查询能量是否到账 |
| 能打开网页的 AI 对话 | [docs.tronergy.io/order](https://docs.tronergy.io/order) 有完整步骤（英文）。加上 `?from=SENDER&to=RECEIVER`，它会检查两个地址并给出链接 |
| 浏览器 | `https://dash.tronergy.io/buy#from=SENDER&to=RECEIVER` 会打开已填好两个地址的购买页面 |
| 你的代码 | [免账户下单的 API](https://docs.tronergy.io/zh/docs/guides/energy-without-account) |

`SENDER` 是发送地址：它转出 USDT，能量也到这里。`RECEIVER` 是收 USDT 的接收地址。付款前，请核对 TRX 收款地址与 dash.tronergy.io 付款页面上的地址是否一致。用自己的钱包一次付清准确金额，不要从交易所付款。能量到账之前不要转出 USDT；到账后请在 50 分钟内转出。整个过程不需要私钥或助记词。

可复制的提示词和完整步骤：[用 AI 订购能量](https://tronergy.io/zh/order-energy-with-ai)。

## 在 AI 助手里使用

Claude、ChatGPT、Cursor、VS Code 或其他 MCP 客户端，可以接入下面两个地址之一：

| 地址 | 助手能做什么 |
| --- | --- |
| `https://docs.tronergy.io/mcp/account` | 你在浏览器里登录 Tronergy 并点击允许，不需要 API 密钥。助手可以读取实时价格、余额和订单。如果你允许花费，它还可以在你设定的上限内租用能量，或者准备由你签名的 USDT 转账并代为广播，有效 24 小时 |
| `https://docs.tronergy.io/mcp` | 不需要账户。读取实时价格，创建由你自己的钱包付款的能量订单 |

```sh
claude mcp add --transport http tronergy https://docs.tronergy.io/mcp/account
claude mcp login tronergy
```

两个会动用预付余额的工具，都要求你先给出最高价格；没有任何工具接受私钥。服务器和脚本使用第二个地址，并在请求头 `x-api-key` 里带上 API 密钥。设置方法和全部工具见 [MCP 指南](https://docs.tronergy.io/docs/guides/mcp)（英文）。Claude Code、Codex 和 Cursor 的插件安装命令见[英文版](README.md#install-as-a-plugin)。

## 安装

| 环境 | 命令 |
| --- | --- |
| JavaScript、TypeScript | `npm install tronergy` |
| Python | `pip install tronergy` |
| PHP | `composer require tronergy/tronergy-php` |
| LangChain | `pip install langchain-tronergy` |
| 自建 n8n | 在 `~/.n8n/nodes` 运行 `npm install --omit=peer --ignore-scripts n8n-nodes-tronergy`，见[说明](packages/n8n-nodes-tronergy#install)（英文） |

npm 上的 `tronergy-node-sdk` 是我们的旧包，调用的是旧 API，新项目请不要使用。

## 指南

中文：

- [快速开始](https://docs.tronergy.io/zh/docs/quickstart)：创建 API 密钥、充值，完成第一笔转账。
- [通过 API 租用能量](https://docs.tronergy.io/zh/docs/guides/rent-energy)：一次请求，租期 1 小时。
- [付款前租用能量](https://docs.tronergy.io/zh/docs/guides/payouts)：适合已经在转出 USDT 的服务器，附 PHP 和 Python 代码。
- [监听 USDT 充值](https://docs.tronergy.io/zh/docs/guides/usdt-deposits)：确认充值，再归集。
- [免账户购买能量](https://docs.tronergy.io/zh/docs/guides/energy-without-account)：每个请求和每种最终状态，附 TypeScript 代码。
- [在聊天中订购能量](https://docs.tronergy.io/zh/docs/guides/order-in-chat)

英文：

- [把 Tronergy 接为第二个能量供应商](https://docs.tronergy.io/docs/guides/second-provider)：保留现有供应商，同一份能量不会付两次钱。
- [让钱包支持没有 TRX 的 USDT 转账](https://docs.tronergy.io/docs/guides/wallet-integration)：哪些步骤在应用里、在你的服务器上、在 Tronergy 完成。
- [让 AI 代理购买 TRON 能量](https://docs.tronergy.io/docs/guides/ai-agent-energy)：代理用自己的钱包付款，花费上限写在你的代码里。
- [在自己的电脑上测试](https://docs.tronergy.io/docs/guides/test-on-your-computer)：使用本仓库的模拟 API，不花 TRX。
- [上线前检查](https://docs.tronergy.io/docs/guides/before-you-go-live)：实际交付数据、检查清单和限制。

## 仓库内容

| 目录 | 内容 |
| --- | --- |
| [openapi](openapi) | 客户 API 的 OpenAPI 文件 |
| [packages/js](packages/js) | JavaScript 和 TypeScript SDK，带命令行工具 `npx tronergy price` |
| [packages/python](packages/python) | Python SDK，附[付款示例](packages/python/examples/payout/payout.py) |
| [packages/php](packages/php) | PHP SDK，附[付款示例](packages/php/examples/payout/payout.php) |
| [packages/langchain-tronergy](packages/langchain-tronergy) | LangChain 工具，比较燃烧 TRX 和租用能量，只读取价格 |
| [packages/n8n-nodes-tronergy](packages/n8n-nodes-tronergy) | n8n 节点 |
| [examples/compare-energy-cost](examples/compare-energy-cost) | 离线比较：租用能量、燃烧 TRX 或使用其他供应商，不需要 API 密钥 |
| [examples/http-requests](examples/http-requests) | 价格请求和测试订单，适用于 VS Code、httpYac 和 JetBrains |
| [examples/agent-energy](examples/agent-energy) | 有自己钱包的 AI 代理在花费上限内购买能量，演示不会付款 |
| [postman](postman) | Postman 集合，第一个文件夹不需要密钥 |

其他示例、修改 API 文件的方法、测试和发布流程，见[英文版](README.md#what-is-here)。

## 相关工具

这些小工具开源，不需要 Tronergy 账户：

- [tron-usdt-fee](https://github.com/Tronergy/tron-usdt-fee/blob/main/README.zh-CN.md)：一笔 USDT 转账要花多少手续费。`npx tron-usdt-fee 接收地址`
- [tron-tx-verdict](https://github.com/Tronergy/tron-tx-verdict/blob/main/README.zh-CN.md)：已发出的交易是否最终确认，能不能安全地重新付款
- [tron-error-explainer](https://github.com/Tronergy/tron-error-explainer/blob/main/README.zh-CN.md)：TRON 报错是什么意思，下一步该做什么
- [tron-mock-node](https://github.com/Tronergy/tron-mock-node)：模拟 TRON 节点，用来测试超时、交易丢失和付款失败（英文）
- [tron-permissions](https://github.com/Tronergy/tron-permissions)：读取、生成和检查多签权限（英文）
- [tron-energy-price-history](https://github.com/Tronergy/tron-energy-price-history/blob/main/README.zh-CN.md)：65,000 能量每小时的租用价格，CSV 格式，每天更新
- [tron-energy-mcp](https://github.com/Tronergy/tron-energy-mcp/blob/main/README.zh-CN.md)：在 Claude、Codex 等 AI 助手里查看价格并订购能量，不需要账户

有问题请写信到 tronergy.io@gmail.com。MIT 许可证。本页译自[英文版](README.md)，如有出入，以英文版为准。
