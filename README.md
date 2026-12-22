# The Self-Documenting Codebase (OKF Skills)

> **Live Interactive Visualizer & Token Simulator:** [👉 Visit the Interactive OKF Playbook & Simulator](https://eloybar.github.io/okf-skills/)
>
> **🎓 OKF Academy Interactive Course (v0.2):** [👉 Launch the Interactive Web Course (`course.html`)](https://eloybar.github.io/okf-skills/course.html) | [📖 Read the 7-Module Markdown Curriculum (`docs/course/README.md`)](docs/course/README.md)

Integrating Open Knowledge Format (OKF) specifications with LLM skills constructs an adaptable, zero-rot knowledge ecosystem for brownfield and greenfield repositories.

---

## 🧭 What is OKF v0.2 & What Does `okf-skills` Solve?

### What is OKF v0.2?
**[OKF v0.2 (Open Knowledge Format)](docs/SPEC.md)** is a minimal, open specification for storing curated knowledge about code, data, and systems as a plain directory of Markdown files with YAML frontmatter—readable by humans, parseable by AI agents, diffable in Git, and portable without proprietary tooling or runtimes.

It solves two core problems:
1. **Fragmented, locked-in context** — Replaces ad-hoc wikis and incompatible agent memory formats with a single, Git-native, tool-agnostic structure (`index.md`, `log.md`, and typed concept files) that both humans and agents can produce, consume, and exchange.
2. **Untrustworthy agent-maintained knowledge** — Plain Markdown breaks down once AI agents continuously write and update docs. v0.2 adds a minimal set of first-class frontmatter conventions to answer five operational questions without prescribing a runtime:
   - **Provenance** (`sources`, footnote citations): *Where did this come from?*
   - **Trust** (`generated`, `verified` → `unverified` / `machine-confirmed` / `human-reviewed`): *How much should I trust it?*
   - **Freshness** (`stale_after`): *Is it still current?*
   - **Lifecycle** (`status`: `draft` / `stable` / `deprecated`): *Is this the active version?*
   - **Attestation** (`type: Attested Computation` with `executor` and deterministic `attester`): *Was this metric/number produced the sanctioned way?*

### What does `okf-skills` solve?
**`okf-skills`** is a suite of plug-and-play AI agent skills and CLI tools that turns the OKF v0.2 specification into a **self-documenting, zero-rot codebase**. While OKF v0.2 defines *how* knowledge is structured on disk, this repository operationalizes it into a closed **Knowledge Loop** that hooks directly into how coding agents (Antigravity, Claude Code, Codex, etc.) read, edit, and ship code:

1. **Agent & Developer "Cold Starts"** — Instead of re-exploring a repo from scratch every session, agents query targeted, pre-curated concepts (`okf-query`) before touching code.
2. **Token Bloat & Noisy Context** — Injects only the architectural context bound to the specific files or topics being edited, rather than dumping raw source files into the prompt.
3. **Documentation Rot & Code-Doc Drift** — Enforces pre-work grounding and post-edit verification gates (`AGENTS.md`, `okf-maintain`, `okf-lint --drift`) so concepts are updated alongside code changes and Git-verified against drift.
4. **Manual Maintenance Overhead** — Automates the entire lifecycle of a knowledge base: capturing tribal knowledge (`okf-wayfinder`), upgrading v0.1 bundles (`--upgrade`), pruning stale/orphaned docs (`--prune`), visualizing the graph (`okf-visualize`), and learning from session/telemetry misses (`okf-learn`).

---

## 🔄 The Knowledge Loop Lifecycle

The self-documenting codebase runs on a closed-loop system of continuous concept mapping, steering, verification, and retrospective self-improvement:

```mermaid
graph TD
    I["09. Bundle Upgrader (/okf-upgrade)"] --> A["01. OKF Specification"]
    A --> B["02. Initial Bundle (/okf)"]
    B --> C["03. Guided Onboarding (/okf-wayfinder)"]
    C --> D["04. AGENTS.md Steering"]
    D --> E["05. Context Retrieval (/okf-query)"]
    E --> F["06. Upkeep Maintenance (/okf-maintain)"]
    F -->|Auto-Upkeep| C
    F --> G["07. Drift Linter (/okf-lint)"]
    G -->|PR Validation| C
    G --> H["08. Visualizer Graph (/okf-visualize)"]
    H -->|HITL Review| C
    G --> J["10. Lifecycle Pruner (/okf-prune)"]
    J -->|Garbage Collection| C
    F --> K["11. Self-Improvement (/okf-learn)"]
    K -->|Retrospective Remediation| C
```

### 1. OKF Specification
Establishes typed Markdown concepts to store codebase architecture, core domain models, and solutions.
* **Component**: [okf/SKILL.md](okf/SKILL.md)

### 2. Initial Bundle Creation
Builds the first set of concepts under `./docs/okf/` to document the codebase's architecture and lessons learned.
* **Component**: [okf/SKILL.md](okf/SKILL.md)

### 3. Guided Wizard Onboarding
Interviews developers or agents to capture tribal business context, SLAs, and downstream clients without manual typing overhead.
* **Component**: [okf-wayfinder/SKILL.md](okf-wayfinder/SKILL.md)

### 4. AGENTS.md Steering Notice
Informs incoming LLM agents (like Antigravity or Claude Code) that the repository has a structured knowledge base, providing instructions on how to use it.
* **Component**: `AGENTS.md` (root directory configuration)

### 5. Context Retrieval
Scans the OKF bundle to retrieve and inject matching concepts into agent prompts based on workspace files or search keywords.
* **Component**: [okf-query/SKILL.md](okf-query/SKILL.md)

### 6. Model-Invoked Maintenance
Automatically runs post-edit checks to verify that modifications to files don't render documentation out of date. **Feeds directly back into Step 3 to complete the Autonomous Upkeep loop.**
* **Component**: [okf-maintain/SKILL.md](okf-maintain/SKILL.md)

### 7. Drift Linter
Verifies frontmatter compliance, checks link integrity, and detects documentation-code drift by comparing git logs against concept timestamps.
* **Component**: [okf-lint/SKILL.md](okf-lint/SKILL.md)

### 8. Interactive Visualization
Generates dynamic Cytoscape.js HTML graph visualizations of concepts, dependencies, and connections. **Serves as the entry point for the Human-in-the-Loop (HITL) Refinement loop.**
* **Component**: [okf-visualize/SKILL.md](okf-visualize/SKILL.md)

### 9. Bundle Upgrader
Migrates legacy OKF v0.1 bundles to the modern OKF v0.2 format, correcting schema definitions and fixing bare links (`maintain.js --upgrade`).
* **Component**: [okf-maintain/SKILL.md](okf-maintain/SKILL.md) (`okf-maintain/scripts/upgrade.js`)

### 10. Lifecycle Pruning & Garbage Collection
Audits, archives, and cleans up expired, deprecated, broken, or orphaned concepts across the knowledge base (`maintain.js --prune`).
* **Component**: [okf-maintain/SKILL.md](okf-maintain/SKILL.md) (`okf-maintain/scripts/prune.js`)

### 11. Retrospective Self-Improvement & Telemetry Loop
Audits agent conversation transcripts (`transcript.jsonl`), passive CLI telemetry (`~/.okf/telemetry.jsonl`), and cross-repo skill learning notes (`~/.okf/skill-learnings.jsonl`) to extract qualitative lessons and auto-remediate query misses or context bloat.
* **Component**: [okf-learn/SKILL.md](okf-learn/SKILL.md)

---

## ⚡ Why This Approach is Effective

* **Eliminating the "Cold Start":** When a new developer or agent joins a project, they do not need to spend hours manually reading files to construct a mental model.
* **Adaptive Context Scaling:** Rather than providing a raw dump of files, agents ingest only the relevant concept bundles.
* **Zero Documentation Rot:** By hooking into the agent's edit lifecycle, concepts are kept fresh with every commit.

---

## 📥 Installation & Setup

You can install, update, or remove these skills using any of the following methods:

### Method 1: Using the `skills` CLI
If your agent environment supports the `npx skills@latest` tool:

* **Workspace-Specific Installation (Local)**:
  To install all skills automatically for the current project directory (under `.agents/skills/`):
  ```bash
  npx skills@latest add eloybar/okf-skills --all
  ```
* **Global Installation (All Workspaces)**:
  Running `npx skills@latest add eloybar/okf-skills --global` will normally fail with a `PromptScript does not support global skill installation` error because the CLI attempts to install PromptScript globally. 
  
  To bypass this and install all skills globally for a specific agent:
  * **For Antigravity / Gemini CLI**:
    ```bash
    npx skills@latest add eloybar/okf-skills --global --agent antigravity --all
    ```
  * **For Claude Code**:
    ```bash
    npx skills@latest add eloybar/okf-skills --global --agent claude-code --all
    ```
  * **For Codex**:
    ```bash
    npx skills@latest add eloybar/okf-skills --global --agent codex --all
    ```
  * **For Hermes**:
    ```bash
    npx skills@latest add eloybar/okf-skills --global --agent hermes --all
    ```
* **To Check for Updates / Update / Remove**:
  ```bash
  npx skills@latest check
  npx skills@latest update okf okf-wayfinder okf-query okf-lint okf-maintain okf-visualize okf-learn
  npx skills@latest remove okf okf-wayfinder okf-query okf-lint okf-maintain okf-visualize okf-learn
  ```

> [!TIP]
> **Node.js Requirement:** The `npx skills@latest` tool requires Node.js v16+ (v18+ or v20+ recommended). If you get an `Unexpected token import` or `ERR_REQUIRE_ESM` error, or if the skills are not getting correctly registered/copied to your agent's config folder, use **Method 2 (Local Script)** instead.

> [!WARNING]
> **Antigravity / Claude Code Visibility Issues:** The `npx skills@latest --global` tool installs skills to a universal directory (`~\.agents\skills`) but sometimes fails to propagate or link them to the specific paths that Google Antigravity (`~/.gemini/config/skills`) or Claude Code (`~/.claude/skills`) search. If you run the global `npx skills` command and still do not see all the skills inside your active agent sessions, please use **Method 2 (Local Script Installer)** to copy the files directly and reliably to all agent paths.

---

### Method 2: Local Script Installer (Idempotent clone/update)
This method clones or updates the skills repository locally and executes the installation script to copy them directly to your global agent paths.

1. **Clone or update the repository and run the installer**:
   * **Windows (PowerShell)**:
     ```powershell
     if (Test-Path okf-skills\.git\HEAD) { git -C okf-skills fetch origin main; if ($LASTEXITCODE -eq 0) { git -C okf-skills reset --hard origin/main } } else { if (Test-Path okf-skills) { Remove-Item okf-skills -Recurse -Force }; git clone https://github.com/eloybar/okf-skills.git }; if ($LASTEXITCODE -eq 0) { powershell -ExecutionPolicy Bypass -File .\okf-skills\install.ps1 }
     ```
   * **macOS / Linux (Bash)**:
     ```bash
     if [ -f "okf-skills/.git/HEAD" ]; then git -C okf-skills fetch origin main && git -C okf-skills reset --hard origin/main; else rm -rf okf-skills && git clone https://github.com/eloybar/okf-skills.git; fi && bash ./okf-skills/install.sh
     ```

2. **Clean up the clone** (Optional — you can safely delete the repository folder afterward):
   * *Windows*: `Remove-Item -Path okf-skills -Recurse -Force`
   * *macOS/Linux*: `rm -rf okf-skills`

* **To Update**: Simply re-run `./okf-skills/install.sh` or `.\okf-skills\install.ps1` (both scripts automatically `fetch` + `reset --hard origin/main` when invoked from a clean `okf-skills` clone, avoiding `git pull` divergent-branch errors), or run the command from step 1 again:
  * *Windows*: `powershell -ExecutionPolicy Bypass -File .\okf-skills\install.ps1 -Agent All`
  * *macOS/Linux*: `bash ./okf-skills/install.sh --agent All`
* **To Remove**: Run the installer with the remove action:
  * *Windows*: `powershell -ExecutionPolicy Bypass -File .\okf-skills\install.ps1 -Action Remove`
  * *macOS/Linux*: `bash ./okf-skills/install.sh --action Remove`

---

### Method 3: Direct Web Installer (Fastest - No Clone Required)
This method executes the installer directly from GitHub. It automatically downloads, extracts, and installs the latest version of the skills without needing to clone the repository or install Node.js.

* **Windows (PowerShell)**:
  ```powershell
  irm https://raw.githubusercontent.com/eloybar/okf-skills/main/install.ps1 | iex
  ```
* **macOS / Linux (Bash)**:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/eloybar/okf-skills/main/install.sh | bash
  ```

For pinned release tags/SHAs with optional SHA-256 archive verification:
* **Windows (PowerShell)**:
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Ref v1.10.0 -Sha256 <64-char-hex>
  ```
* **macOS / Linux (Bash)**:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/eloybar/okf-skills/v1.10.0/install.sh | bash -s -- --ref v1.10.0 --sha256 <64-char-hex>
  ```

> [!NOTE]
> **Common Agent Skills Directories:**
> * **Google Antigravity / Gemini CLI**: `~/.gemini/config/skills`
> * **Claude Code**: `~/.claude/skills`
> * **Cursor / General Agents**: `~/.agents/skills`
> * **Codex**: `~/.codex/skills`

----

## 🚀 Quick Start (OKF in Action)

Once you have installed the skills, here is how you use them in your development workflow:

### Scenario A: Greenfield Project (Bootstrapping New Repositories)
If you are starting a fresh project and want to lay down solid agent-steering guidelines from Day 1:

1. **Launch your agent** in the project directory:
   ```bash
   # Run the startup command for your preferred agent CLI:
   agy      # Google Antigravity
   claude   # Claude Code
   pi       # Pi
   hermes   # Hermes
   codex    # Codex
   ```
2. **Bootstrap the OKF bundle**: Ask the agent to initialize OKF:
   > "initialize OKF" (or run the `/okf` custom command)
3. **What happens**:
   * The agent automatically creates an `okf/` folder at the root.
   * It populates it with standard index and log files.
   * It writes a root-level `AGENTS.md` file directing all future agent sessions to read and maintain the OKF bundle.
   * It begins drafting initial concept files describing the starting code architecture.

---

### Scenario B: Brownfield Project (Maintaining Existing Codebases)
If you have an existing codebase and are making changes (like refactoring a module, adding a database table, or introducing a service):

1. **Work on your task** as usual using the agent:
   > "add a new checkouts database table and API endpoint"
2. **Automated Upkeep (No manual action required)**:
   * Because the root-level `AGENTS.md` directs all future agent sessions to read and maintain the OKF bundle, the agent will **automatically run the upkeep pipeline** (`okf-maintain` skill) as part of finishing its task.
   * The agent scans your codebase modifications, detects that the checkout database structure and API endpoint were added, and automatically generates or updates the concept files (e.g. `okf/tables/checkouts.md`).
   * It automatically updates the global `okf/index.md` index and appends an entry to `okf/log.md`.
   * Your codebase and its agent-navigable documentation remain in perfect, automated sync without you ever having to ask!

----

## 🛠️ Repository Contents

This repository implements the above pipeline via the following custom agent skills:

* **[okf/](okf/)**: Handles creation and structure of Open Knowledge Format (OKF) bundles.
* **[okf-wayfinder/](okf-wayfinder/)**: Guides users through bootstrapping and documenting concepts using context-aware questionnaires.
* **[okf-maintain/](okf-maintain/)**: Runs post-edit drift sync, concept verification (`--verify` & `--stale-after`), lifecycle pruning (`--prune`), and v0.2 bundle/skill upgrades (`--upgrade`, `--skills`).
* **[okf-visualize/](okf-visualize/)**: Generates the interactive Cytoscape graphs.
* **[okf-lint/](okf-lint/)**: Statically analyzes the bundle to check conformance, link integrity, and concept drift.
* **[okf-query/](okf-query/)**: Performs keyword search and codebase-resource context retrieval.
* **[okf-learn/](okf-learn/)**: Audits session transcripts and passive CLI telemetry to extract qualitative lessons and auto-remediate bundle and skill friction.
* **[templates/hooks/](templates/hooks/README.md)**: Optional deterministic enforcement templates (Git `pre-commit` drift gate and native Claude Code / Antigravity `PreToolUse` + `Stop` hook configs; install via `node okf-maintain/scripts/maintain.js --install-hooks`).
* **[index.html](index.html)**: The visual playbook and token simulator.



---

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
