# RepoSense AI

Ask questions about any GitHub repository and get answers grounded in its
actual code — plus health checks, a README generator and a security scan.

```
GitHub URL -> Clone -> Parse -> Chunk -> Embed -> Qdrant
           -> Semantic Search -> Groq LLM -> Grounded Answer -> Next.js UI
```

Every answer cites the files it came from. When the code does not contain the
answer, it says so instead of inventing one.

---

## Features

| Page | What it does |
|------|--------------|
| **Projects** | Import a public or private GitHub repo: clone, chunk, embed, index |
| **Overview** | Languages, file sizes, chunk counts for the selected repo |
| **AI Insights** | Multi-turn chat over the code, with file citations |
| **Risk Analysis** | 6 health checks + a Semgrep security scan |
| **Docs** | Generate a README.md from the real files |
| **Analytics** | Usage and indexing statistics |

**Risk Analysis** runs two separate things. Six instant health checks (README
quality, test coverage, documentation, oversized files, hardcoded secrets,
search index) read the file list. The Security Risk Assessment runs
[Semgrep](https://semgrep.dev) Community Edition over the source and groups
findings into five OWASP categories. They stay separate because tidiness and
safety are unrelated — a repo can score 6/6 and still ship a vulnerability.

Findings are labelled **potential issues to review**, never confirmed
vulnerabilities, and a clean scan is never presented as proof the code is safe.

---

## Tech stack

| | |
|---|---|
| Frontend | Next.js 16 (App Router), React 19, Tailwind v4 |
| Backend | FastAPI, Python 3.11+ |
| Vectors | Qdrant 1.19 (Docker), cosine, 384-dim |
| Embeddings | `BAAI/bge-small-en-v1.5` — local, CPU, no API cost |
| LLM | Groq `openai/gpt-oss-120b` |
| Database | SQLite (conversations, repositories, security scans) |
| Security | Semgrep CE, in its own virtualenv |

---

## Quick start

Docker Desktop must be running first. Three terminals:

```powershell
# 1 - Qdrant (from the project root)
docker compose up -d

# 2 - backend
cd backend
.\run_dev.ps1

# 3 - frontend
cd frontend
npm run dev
```

Open **http://localhost:3000**.

### Configuration

Copy `backend/.env.example` to `backend/.env` and fill in:

```ini
GROQ_API_KEY=...        # required for chat and the README generator
GITHUB_TOKEN=...        # only for private repositories
```

Never commit `.env`. It is gitignored, and so is `frontend/.env.local`.

### Security scanning (optional)

Semgrep needs its **own** virtualenv — it requires newer `starlette` and
`pydantic` than FastAPI 0.115 allows, and installing it into the backend venv
breaks the server:

```powershell
python -m venv backend\.venv-semgrep
backend\.venv-semgrep\Scripts\python.exe -m pip install semgrep
```

Without it, every other feature still works; the security card just says it is
not installed.

---

## Project layout

```
backend/
  app/
    main.py                  FastAPI app, startup, /health
    config.py                settings from .env
    api/routes/
      repository.py          import, file list, parsed files
      search.py              semantic search (no LLM)
      chat.py                conversational RAG
      generate.py            README generator
      security.py            Semgrep scan + history
      conversations.py       chat history
      analytics.py           usage stats
    services/
      github_service.py      clone, filter, redact tokens
      parser_service.py      read files + metadata
      chunker_service.py     language-aware, token-based splitting
      embedding_service.py   BGE embeddings
      vector_store.py        Qdrant client
      retrieval_service.py   search + ranking
      rag_service.py         grounded answers, refusal
      readme_service.py      evidence gathering + drafting
      security_service.py    run Semgrep, parse, categorise
    db/                      SQLite schema and queries
  scripts/                   check_step1.py ... check_step14.py
  .venv-semgrep/             Semgrep only (gitignored)

frontend/
  app/
    page.js                  Projects
    overview/  chat/  risk/  readme/  dashboard/  settings/
    globals.css              theme tokens, light + dark
  components/
    Shell.js                 sidebar, nav, status footer
    RepoContext.js           which repository is selected
    SecurityScan.js          Security Risk Assessment card
    ui.js  charts.js  theme.js  AnswerText.js
  lib/
    api.js                   backend calls
    risk.js                  the six health checks
    cache.js                 per-repository result cache

.reposense-data/             clones + SQLite (gitignored)
docker-compose.yml           Qdrant
```

---

## Tests

Each step has a runnable checker. From `backend/`:

```powershell
.\.venv\Scripts\python.exe scripts\check_step1.py    # ... through check_step14
```

| Needs nothing | Needs Qdrant | Needs Qdrant + Groq key |
|---|---|---|
| `check_step1` `check_step2` `check_step3` `check_step10` `check_step14` `check_private_repo` | `check_step5` `check_step6` | `check_step7` `check_step8` `check_step11` `check_step12` `check_step13` |

`check_step4` downloads the embedding model on first run.

---

## Troubleshooting

| Symptom | Cause |
|---|---|
| Every page takes ~4s | Qdrant is down — `docker ps`, then `docker compose up -d` |
| `WinError 10013` on startup | Windows reserved the port. Use another, or see CLAUDE.md |
| "Local copy is unreadable" | A clone was interrupted. Re-import that repo from Projects |
| Security card says not installed | Semgrep venv missing — see above |

---

## Notes

- Embeddings run **locally on CPU** — only the LLM calls leave your machine.
- Tokens are never stored or logged; they are redacted from every error path.
- The README generator reads `.env.example` for variable **names only**.

**[CLAUDE.md](CLAUDE.md)** has the full build log: every step in detail, the
reasoning behind each decision, and the measurements.
