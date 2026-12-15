# Names and Testaments

**Self-Organization and Text Inheritance in an Unscaffolded LLM Agent Colony**

NYU DS-GA 1011 (Fundamentals of Natural Language Processing), Final Project by Beibarys Nyussupov. Full paper PDF: [`paper/main.pdf`](paper/main.pdf).

Most multi-agent LLM evaluations wrap models in detailed character bios, assigned roles, and scripted task loops, making it hard to separate model behavior from prompt engineering. In this project I stripped that scaffolding away: embodied `zai-org/GLM-5.3` agents wake up in a real-time Minecraft survival server (`Paper 1.21.4` + `mineflayer`) with no personas, goals, or tutorials - only a physical body, public chat and private whispers, a persistent personal notebook (`notes.md`), four hidden heritable body-reflex parameters, and the ability to bond with another agent to spawn a child that both parents name.

Across **20 three-hour runs (60 colony-hours, 183 agents)** plus six diagnostic runs, three clear results stand out:

| Finding | Design | Result |
| --- | --- | --- |
| **1. Identity framing reshapes society without changing physical skill** | Study 1: 12 runs (4 matched seeds x 3 naming arms, $N=144$) | Crafting ($p=0.142$) and mortality ($p=0.361$) stay flat, while human-like names (`Ren`, `Nix`) increase public chat ($p=0.0096, \delta=+0.343$), halve direct item sharing ($p<10^{-4}, \delta=-0.481$), and multiply epistemic/anomaly discourse $5.1\times$ ($p<10^{-4}, \delta=+0.704$; consistent in 4/4 seeds). |
| **2. Universal inference-time self-reference collapse** | Study 1: all 12 baseline colonies over Hours 1-3 | Strict physical activity drops from **38.2% to 2.3%** in 12/12 colonies ($Q=24.00, p=6.1\times 10^{-6}$; 143/144 agents down, $p=2.3\times 10^{-25}$) while note-editing climbs from **19.2% to 62.1%** ($p=1.5\times 10^{-5}$). Thinking cycles rise ($p=0.027$) and deaths drop ($p=0.00049$). |
| **3. Group size delays collapse and enables live reproduction** | Study 2A: 6 diagnostic runs + 8 paired 4-founder runs vs. 12-founder baseline | Memory, prompt-role, chat-cooldown, and difficulty fixes all fail at 12 agents (0 births). Shrinking initial group size from 12 to 4 keeps Hour-3 physical share **$3.7\times$ higher** (8.5% vs. 2.3%, $p=0.0015, \delta=+0.812$) and produces **7 live-born children** across 4/8 runs (Fisher $p=0.0144$). |
| **4. First-turn text transfer, live adult care, and reflex null** | Study 2B: `real` intact notes ($n=2$) vs. byte-matched scrambled `placebo` ($n=5$); pooled reflexes ($N=183$) | 2/2 `real` children retain exact shelter/hazard rules on Turn 1 vs. 0/5 `placebo` (all 5 wipe notes), yet 97 direct item handoffs and live coaching from living adults narrow survival to a non-significant directional gap ($-0.04$ vs. $+1.20$ deaths/h vs. concurrent founders, $p=0.381$). Hidden body reflexes inherit cleanly ($r=0.83$-$0.95$ on 3/4 traits) and fire 8,843 flees + 349 eats, yet have zero survival effect ($\rho=+0.049, p=0.510$). Zero custom counterfactual recipes are crafted without hints. |

---

## Visual Overview

### Study 1: Naming Shifts Social Structure Without Changing Physical Competence

![Study 1 Name Framing Effect](paper/figures/fig1_identity_framing.png)

### Universal Self-Reference Collapse and the Group-Size Effect

![Universal Self-Reference Collapse and Group-Size Ablation](paper/figures/fig2_universal_collapse.png)

### Study 2: Live Reproduction, Text Inheritance, and Heritable Body Reflexes

![Study 2 Live Reproduction and Child Survival](paper/figures/fig3_ablation_and_births.png)

![Heritable Body Reflexes vs. Survival](paper/figures/fig4_genetics_vs_cognition.png)

---

## System Architecture

```mermaid
flowchart LR
    subgraph World["Minecraft Server (Paper 1.21.4, matched seeds 424242-424245)"]
        env["3D world state, mobs, blocks, chat"]
        dp["Custom datapack: 3 counterfactual recipes"]
    end

    subgraph Agent["Per-Agent Process (darwin-agent.js)"]
        sense["Plain-text snapshot + social.json"]
        notes["Persistent notes.md (60 KB -> 8 KB)"]
        llm["GLM-5.3 reasoning & tool dispatch"]
        reflex["Hidden body_reflex.js (fleeHp, eatFood, curiosityRadius, hearBias)"]
        sandbox["Sandboxed run_behavior (JS)"]
    end

    subgraph Lineage["Live Two-Parent Reproduction (society_genetics.js)"]
        bond["reproduce(partner, name) + RCON food deduction"]
        split["50/50 parent notes: real intact vs. byte-matched placebo"]
        mut["Midparent reflex traits + bounded Gaussian mutation"]
    end

    env --> sense --> llm
    notes <--> llm
    llm --> sandbox --> env
    env --> reflex --> env
    llm --> bond --> split --> notes
    bond --> mut --> reflex
```

### Why the Collapse Matters

Unlike training-time model collapse (Shumailov et al., 2024), this failure occurs strictly at **inference time** with frozen weights. Once agents write defensive rules into persistent memory (*"do not move until everyone confirms face-to-face"*), verification appears safer than acting in the world, and each broadcast status message adds another line of text to every peer's context. Short 10- to 30-minute evaluations miss it completely because every colony looks active during Hour 1 before stalling across Hours 2 and 3.

---

## Repository Structure

```text
names-and-testaments/
├── darwin-agent.js               # Main Mineflayer + LLM wake loop, tool dispatch, notes, reproduction
├── lib/
│   ├── body_reflex.js            # Automatic survival reflexes (fleeHp, eatFood), combat & movement
│   ├── society_genetics.js       # 4-parameter heritable reflexes, 50/50 note split, byte-matched placebo
│   ├── world_lexicon.js          # Plain-text sensory perception and world phrasing
│   ├── skill_sandbox.js          # Sandboxed JavaScript execution (run_behavior)
│   └── datapack_recipes.js       # Custom counterfactual recipe loader for prismarine-registry
├── datapacks/
│   └── darwin_counterfactual/    # 3 hidden recipes contradicting standard Minecraft rules
├── configure_server.py           # Idempotent Paper 1.21.4 server configurator
├── run_rq2_fresh.sh              # Paired Study 2 runner (real vs. placebo across 4 matched seeds)
├── start-colony.sh               # Colony launcher across identity framing conditions
├── start-agent.sh                # Single-agent launcher
├── prep_morning.py / rcon_run.py # RCON helpers for clean world initialization
├── test_offline_20261123.js      # 62 offline agent & logging unit tests
├── test_body_20261205.js         # 32 body-reflex & observation unit tests
├── test_world_20261205.js        # 15 colony/world setup unit tests
├── test_society_20261205.js      # 55 reproduction, mutation & placebo unit tests (164 total)
└── paper/
    ├── main.pdf                  # Final 13-page camera-ready report
    ├── main.tex                  # LaTeX source
    ├── references.bib            # 11 verified references
    ├── verified_stats.json       # Frozen verified statistics from all 60 colony-hours (N=183)
    ├── make_figures.py           # Portable script reproducing Figures 1-4 and summary stats
    └── figures/                  # Vector PDF + high-DPI PNG figures
```

---

## Reproducing

Raw multi-gigabyte `events.jsonl` logs and Minecraft world saves are omitted from the repository. All reported statistics, figures, unit tests, and the paper PDF reproduce directly from this repository.

### 1. Regenerate all figures and print verified statistics

```bash
pip install numpy scipy matplotlib
python3 paper/make_figures.py
```

### 2. Run all 164 automated unit tests

```bash
npm install
node test_offline_20261123.js
node test_body_20261205.js
node test_world_20261205.js
node test_society_20261205.js
```

### 3. Recompile the paper

```bash
cd paper && tectonic main.tex
# or: pdflatex main && bibtex main && pdflatex main && pdflatex main
```

### 4. Running live colonies (optional)

Set `SERVER_DIR` to a local Paper 1.21.4 server directory and configure an OpenAI-compatible LLM endpoint (`OPENAI_API_KEY` / `OPENAI_BASE_URL` / `DARWIN_MODEL`), then configure a seed and launch:

```bash
python3 configure_server.py --server-dir "$SERVER_DIR" --seed 424242 --difficulty normal --install-datapack
SERVER_DIR="$SERVER_DIR" ./run_rq2_fresh.sh
```

---

## Attribution and AI Usage

NYU DS-GA 1011 (Fundamentals of Natural Language Processing), Fall 2026, Beibarys Nyussupov (`bn2426@nyu.edu`). AI coding assistants were used to help implement parts of the agent runtime, write log-analysis and plotting scripts, and edit wording; the research questions, experimental controls, statistical verification, and direct checks of every reported number and quote against the raw logs are the author's own work.
