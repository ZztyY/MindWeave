# MindWeave（灵织）—— 个人知识智能体与知识图谱平台

MindWeave 是一套面向个人自托管的**第二大脑知识图谱系统 + 多平台远程 MCP 智能体核心**，集成了对话式/多格式文件入库、Graph-RAG 混合检索与关联分析、可视化知识星图工作台、AI 园丁图谱体检与可视化多模型配置中心。

---

## 核心特性

1. **对话式与多格式文件入库**
   - 支持纯文本/读书心得/灵感、网页 URL 自动抓取，以及 `.md` / `.txt` / `.json` / `.csv` / 文字版 `.pdf` / `.epub` / `.docx` 与书页图片（配多模态模型）。
   - 自动拆解原子卡片、提取标签、召回既有知识推荐语义边（`DERIVED_FROM / SUPPORTS / CONTRADICTS / EXTENDS / INSPIRES / RELATES_TO / APPLIES_TO`）并检测认知冲突与重复概念。
2. **Graph-RAG 关联问询与路径发现**
   - 结合语义向量检索、关键词匹配与 `NetworkX` 多跳图谱遍历，严格区分「来自个人知识库（带 `[1]` 溯源引用）」与「AI 延伸建议」，并实时在星图中高亮激活子图与最短路径。
3. **知识星图工作台与双链编辑**
   - 浅色温暖纸墨风为主 + 一键切换深色沉浸星图；支持星图 / 领域簇 / 时间轴布局、生长回放滑块、画布手动连线、`[[双链]]` 自动联想编辑与观点演进时间线。
4. **补充进阶能力**
   - 每日回顾（Daily Review）、跨界灵感碰撞器（Serendipity）、图谱健康度体检（孤岛补链 / 重复合并）、子图一键创作大纲、Obsidian Markdown & JSON 完整导出。
5. **多平台远程 Streamable HTTP MCP Server（双通道）**
   - 暴露标准 `/mcp`（JSON-RPC 2.0 + Bearer Token 鉴权），支持 Claude Desktop / Cursor / Antigravity / Cherry Studio 等直连：
     - `ask_knowledge`、`find_connections`、`explore_node`、`get_daily_review`
     - `ingest_raw` & `ingest_url`（本服务 LLM 提炼通道）
     - `save_structured_note`（外部智能体协同直写通道，跳过二次 LLM 抽取）
6. **可视化模型配置中心（方案 A）**
   - 支持在前端「模型配置」页面热配置 4 路独立模型槽位（主力推理 LLM、轻量入库抽取 LLM、Embedding 向量模型、可选多模态模型），兼容 DeepSeek / Google Gemini / 通义千问 / OpenAI / Ollama 等任意 OpenAI 兼容接口。

---

## 一、云服务器一键自托管部署（Docker Compose + PostgreSQL 16 + pgvector）

```bash
# 1. 复制并修改环境变量（务必修改数据库密码与 MCP_ACCESS_TOKEN）
cp .env.example .env

# 2. 启动 PostgreSQL 16 (pgvector) + FastAPI/MCP 后端 + Nginx Web 前端
docker compose up -d --build
```

部署完成后：
- **Web 知识图谱工作台**：`http://<你的服务器IP>:8080`（建议前置 Caddy / Nginx 配置 HTTPS 域名）
- **远程 Streamable HTTP MCP 端点**：`https://你的域名/mcp`
- 在 Web 后台 **「模型配置」** 页面填入你的 DeepSeek / Gemini / 通义千问 / OpenAI API Key 即可热切换启用云端模型；在 **「多平台 MCP」** 页面一键复制 Cursor / Antigravity / Claude / Cherry Studio 配置。

---

## 二、本地开发启动

### 1. 启动后端（FastAPI + Remote MCP）
```powershell
cd backend
.\.venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8000 --reload
```
（未配置 `DATABASE_URL` 时默认使用 `./data/mindweave_dev.db` 本地开发库；配置 PostgreSQL 16 `DATABASE_URL` 后自动启用 `pgvector` 与 GIN 全文索引。）

### 2. 启动前端（Vite + React 19）
```powershell
cd frontend
npm install
npm run dev
```
访问 http://localhost:5173/（已自动代理 `/api` 与 `/mcp` 至 `127.0.0.1:8000`）。
