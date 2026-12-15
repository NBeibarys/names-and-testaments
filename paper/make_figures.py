#!/usr/bin/env python3
"""Generate publication-ready figures and exact summary tables from verified_stats.json."""
import json, os
import numpy as np
from scipy import stats
import matplotlib as mpl
import matplotlib.pyplot as plt

mpl.rcParams.update({
    "font.family": "DejaVu Sans",
    "font.size": 9.5,
    "axes.titlesize": 10.5,
    "axes.titleweight": "bold",
    "axes.labelsize": 9.5,
    "xtick.labelsize": 8.8,
    "ytick.labelsize": 8.8,
    "legend.fontsize": 8.5,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "axes.grid": True,
    "grid.alpha": 0.25,
    "grid.linestyle": "--",
    "pdf.fonttype": 42,
    "ps.fonttype": 42,
    "figure.facecolor": "white",
    "axes.facecolor": "white",
})

# Okabe-Ito colorblind-safe palette
C_BLUE   = "#0072B2"
C_ORANGE = "#D55E00"
C_GREEN  = "#009E73"
C_PURPLE = "#CC79A7"
C_AMBER  = "#E69F00"
C_SKY    = "#56B4E9"
C_GRAY   = "#4D4D4D"

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(BASE_DIR, "figures")
os.makedirs(OUT_DIR, exist_ok=True)

with open(os.path.join(BASE_DIR, "verified_stats.json")) as f:
    D = json.load(f)

def cliffs_delta(x, y):
    x, y = list(x), list(y)
    gt = sum(1 for a in x for b in y if a > b)
    lt = sum(1 for a in x for b in y if a < b)
    return (gt - lt) / (len(x) * len(y))

def save_fig(fig, name):
    fig.savefig(f"{OUT_DIR}/{name}.pdf", dpi=300)
    fig.savefig(f"{OUT_DIR}/{name}.png", dpi=300)
    plt.close(fig)
    print(f"Saved {OUT_DIR}/{name}.{{pdf,png}}")

# =========================================================================
# FIGURE 1: Study 1 Identity Framing Effect (N=144, n=48/condition)
# =========================================================================
conds = ["labeled", "opaque", "named"]
cond_labels = ["Labeled\n(Agent_01..12)", "Opaque\n(xdhsx..)", "Named\n(Ren..Ash)"]
cond_colors = [C_BLUE, C_AMBER, C_ORANGE]
rng = np.random.default_rng(424242)

fig, axes = plt.subplots(1, 4, figsize=(11.2, 3.1), layout="constrained")
panels = [
    ("craft_ok", "Successful Crafts / Agent", "(a) Physical Control: Craft\n(KW p = 0.142, n.s.)"),
    ("say", "Public Speech Calls (say)", "(b) Public Speech\n(KW p = 0.0096, δ = +0.34)"),
    ("give", "Item Transfers (give_item)", "(c) Direct Cooperation\n(KW p < 10⁻⁴, δ = −0.48)"),
    ("epi_hits", "Epistemic / Anomaly Terms", "(d) Epistemic Discourse\n(KW p < 10⁻⁴, δ = +0.70)"),
]
for ax, (col, ylab, title) in zip(axes, panels):
    groups = [[a[col] for r in D["rq1"] if r["cond"] == c for a in r["agents"]] for c in conds]
    bp = ax.boxplot(
        groups, positions=[0, 1, 2], widths=0.48, patch_artist=True, showfliers=False,
        medianprops=dict(color="black", linewidth=1.8),
        whiskerprops=dict(color=C_GRAY, linewidth=1.1),
        capprops=dict(color=C_GRAY, linewidth=1.1),
    )
    for patch, col_c in zip(bp["boxes"], cond_colors):
        patch.set_facecolor(col_c)
        patch.set_alpha(0.30)
        patch.set_edgecolor(col_c)
        patch.set_linewidth(1.2)
    for i, (vals, col_c) in enumerate(zip(groups, cond_colors)):
        jit = rng.normal(0, 0.07, size=len(vals))
        ax.scatter(np.full(len(vals), i) + jit, vals, color=col_c, alpha=0.55, s=14, edgecolors="none", zorder=3)
    ax.set_xticks([0, 1, 2])
    ax.set_xticklabels(cond_labels, fontsize=8.0)
    ax.set_ylabel(ylab)
    ax.set_title(title, fontsize=9.2)
    ax.set_ylim(bottom=-max(1, max(max(g) for g in groups)*0.04))

fig.suptitle("Study 1: Agent-ID Framing Leaves Physical Capability Intact While Reshaping Social & Epistemic Behavior (N = 144)", fontsize=10.5, fontweight="bold")
save_fig(fig, "fig1_identity_framing")

# =========================================================================
# FIGURE 2: Universal Self-Reference Collapse + Group-Size Ablation
# =========================================================================
fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(10.6, 3.8), layout="constrained")

# Panel (a): Study 1 30-minute bins (N=12 colonies)
x_m30 = np.array([15, 45, 75, 105, 135, 165])
phys_mat = np.array([[r["m30"][str(i)]["sphys_pct"] for i in range(6)] for r in D["rq1"]])
wrt_mat  = np.array([[r["m30"][str(i)]["write_pct"] for i in range(6)] for r in D["rq1"]])

for row in phys_mat:
    ax1.plot(x_m30, row, color=C_BLUE, alpha=0.18, linewidth=1.0)
for row in wrt_mat:
    ax1.plot(x_m30, row, color=C_ORANGE, alpha=0.18, linewidth=1.0)

p_med, p_q25, p_q75 = np.median(phys_mat, 0), np.percentile(phys_mat, 25, 0), np.percentile(phys_mat, 75, 0)
w_med, w_q25, w_q75 = np.median(wrt_mat, 0), np.percentile(wrt_mat, 25, 0), np.percentile(wrt_mat, 75, 0)

ax1.fill_between(x_m30, p_q25, p_q75, color=C_BLUE, alpha=0.18)
ax1.fill_between(x_m30, w_q25, w_q75, color=C_ORANGE, alpha=0.18)
ax1.plot(x_m30, p_med, color=C_BLUE, marker="o", linewidth=2.3, label="Strict Physical Share (median ± IQR)")
ax1.plot(x_m30, w_med, color=C_ORANGE, marker="s", linewidth=2.3, label="Write / Order Share (median ± IQR)")

ax1.set_xticks(x_m30)
ax1.set_xticklabels(["0–30", "30–60", "60–90", "90–120", "120–150", "150–180"])
ax1.set_xlabel("Elapsed Colony Time (minutes)")
ax1.set_ylabel("Share of Total Tool Calls (%)")
ax1.set_ylim(0, 82)
ax1.set_title("(a) Study 1: Universal Self-Reference Collapse\n(12/12 colonies down; Friedman Q = 24.0, p = 6.1×10⁻⁶)")
ax1.legend(loc="upper center", frameon=True, framealpha=0.92)

# Panel (b): Hourly Strict Physical Share — Study 1 (12f) vs Ablation (12f fixed) vs Study 2 (4f fixed)
hrs = np.array([1, 2, 3])
rq1_h = np.array([[r["hr"][str(i)]["sphys_pct"] for i in range(3)] for r in D["rq1"]])
rq2_h = np.array([[r["hr"][str(i)]["sphys_pct"] for i in range(3)] for r in D["rq2"]])
abl_h = [D["ablation12"]["hr"]["0"]["sphys_pct"], D["ablation12"]["hr"]["1"]["sphys_pct"]]

for row in rq1_h:
    ax2.plot(hrs - 0.04, row, color=C_BLUE, alpha=0.16, linewidth=1.0)
for row in rq2_h:
    ax2.plot(hrs + 0.04, row, color=C_GREEN, alpha=0.22, linewidth=1.0)

ax2.fill_between(hrs, np.percentile(rq1_h, 25, 0), np.percentile(rq1_h, 75, 0), color=C_BLUE, alpha=0.16)
ax2.fill_between(hrs, np.percentile(rq2_h, 25, 0), np.percentile(rq2_h, 75, 0), color=C_GREEN, alpha=0.18)

ax2.plot(hrs, np.median(rq1_h, 0), color=C_BLUE, marker="o", linewidth=2.3, label="Study 1: 12 founders baseline (N = 12)")
ax2.plot([1, 2], abl_h, color=C_ORANGE, marker="^", linestyle="--", linewidth=2.0, label="Ablation: 12 founders + all fixes (N = 1, 132m)")
ax2.plot(hrs, np.median(rq2_h, 0), color=C_GREEN, marker="D", linewidth=2.3, label="Study 2: 4 founders + all fixes (N = 8)")

# Annotate significance at H2 and H3
ax2.annotate("MW p = 0.031\n(δ = +0.58)", xy=(2, np.median(rq2_h[:,1])), xytext=(2.12, 39),
             arrowprops=dict(arrowstyle="->", color=C_GRAY, lw=0.9), fontsize=8.2, color=C_GRAY)
ax2.annotate("3.7× higher\nMW p = 0.0015\n(δ = +0.81)", xy=(3, np.median(rq2_h[:,2])), xytext=(2.28, 22),
             arrowprops=dict(arrowstyle="->", color=C_GRAY, lw=0.9), fontsize=8.2, color=C_GRAY)

ax2.set_xticks([1, 2, 3])
ax2.set_xticklabels(["Hour 1\n(0–60m)", "Hour 2\n(60–120m)", "Hour 3\n(120–180m)"])
ax2.set_xlabel("Colony Hour")
ax2.set_ylabel("Strict Physical Action Share (%)")
ax2.set_ylim(0, 82)
ax2.set_title("(b) Group-Size Ablation Delays Collapse\n(Study 2: 8/8 down, Friedman Q = 16.0, p = 0.0003)")
ax2.legend(loc="upper right", frameon=True, framealpha=0.92, fontsize=8.0)

save_fig(fig, "fig2_universal_collapse")

# =========================================================================
# FIGURE 3: Reproduction Unlock (Study 2A) & Real vs Placebo Children (Study 2B)
# =========================================================================
fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(10.6, 3.7), layout="constrained")

# Panel (a): Births per colony across Study 2 runs vs Study 1 (0/12)
runs_order = [
    ("424242_real", "424242\nreal"), ("424242_placebo", "424242\nplacebo"),
    ("424243_real", "424243\nreal"), ("424243_placebo", "424243\nplacebo"),
    ("424244_real", "424244\nreal"), ("424244_placebo", "424244\nplacebo"),
    ("424245_real", "424245\nreal"), ("424245_placebo", "424245\nplacebo"),
]
by_run = {r["run"]: r for r in D["rq2"]}
b_vals = [sum(1 for a in by_run[f"seed_{k}"]["agents"] if a["gen"] > 0) for k, _ in runs_order]
b_cols = [C_BLUE if "real" in k else C_ORANGE for k, _ in runs_order]
x_idx = np.arange(len(runs_order))

bars = ax1.bar(x_idx, b_vals, color=b_cols, alpha=0.82, edgecolor="black", linewidth=0.7, width=0.62)
kid_labels = {
    0: "1\n(Kai)", 1: "2\n(Aia, Rook)", 2: "0", 3: "3\n(Kova, Tarn,\nVeska)",
    4: "1\n(Kai)", 5: "0", 6: "0", 7: "0",
}
for idx, lbl in kid_labels.items():
    y_pos = b_vals[idx] + 0.08
    col_txt = C_GRAY if b_vals[idx] == 0 else "black"
    wt = "normal" if b_vals[idx] == 0 else "bold"
    ax1.text(idx, y_pos, lbl, ha="center", va="bottom", fontsize=7.4, fontweight=wt, color=col_txt)

ax1.axhline(0, color="black", linewidth=0.8)
ax1.set_xticks(x_idx)
ax1.set_xticklabels([lbl for _, lbl in runs_order], fontsize=7.5)
ax1.set_yticks([0, 1, 2, 3])
ax1.set_xlabel("Terrain Seed and Lineage Arm")
ax1.set_ylabel("Live-Born Child Agents (count)")
ax1.set_ylim(0, 4.05)
ax1.set_title("(a) Study 2 Live-Born Children by Seed & Arm\n(4 of 8 runs had births; 7 children total)")
from matplotlib.patches import Patch
ax1.legend(handles=[
    Patch(facecolor=C_BLUE, edgecolor="black", alpha=0.82, label="Real Notes (2 children)"),
    Patch(facecolor=C_ORANGE, edgecolor="black", alpha=0.82, label="Placebo Notes (5 children)"),
], loc="upper right", frameon=True, framealpha=0.92, fontsize=8.0)

# Panel (b): Child mortality relative to concurrent same-world founders
kids = D["rq2_children"]
real_k = [c for c in kids if c["arm"] == "real"]
plac_k = [c for c in kids if c["arm"] == "placebo"]

ax2.axhline(0, color=C_GRAY, linestyle="--", linewidth=1.2, label="Same-world concurrent founders (0 = parity)")

# Plot individual points with labels
for i, (grp, xpos, col, mkr) in enumerate([(real_k, 0, C_BLUE, "o"), (plac_k, 1, C_ORANGE, "s")]):
    ys = [c["diff_conc"] for c in grp]
    xs = np.linspace(xpos - 0.14, xpos + 0.14, len(grp)) if len(grp) > 1 else [xpos]
    ax2.scatter(xs, ys, color=col, marker=mkr, s=68, edgecolor="black", linewidth=0.8, zorder=4)
    # Mean horizontal bar
    ax2.hlines(np.mean(ys), xpos - 0.24, xpos + 0.24, color=col, linewidth=2.6, zorder=3)
    for x0, y0, c in zip(xs, ys, grp):
        tag = f"{c['name']} ({str(c['seed'])[-2:]})"
        offsets = {
            "Kai":   (0.0, -0.34 if y0 < 0 else 0.34),
            "Aia":   (0.0, -0.36),
            "Rook":  (-0.18, 0.36),
            "Kova":  (0.0, -0.40),
            "Tarn":  (0.18, 0.36),
            "Veska": (0.0, 0.34),
        }
        dx, dy = offsets.get(c["name"], (0.0, 0.30))
        ax2.text(x0 + dx, y0 + dy, tag, ha="center", va="center", fontsize=7.6)

ax2.annotate("Live parent chat\nrescued Aia (0 deaths)", xy=(0.86, -2.04), xytext=(0.15, -2.35),
             arrowprops=dict(arrowstyle="->", color=C_GRAY, lw=0.9), fontsize=7.8, color=C_GRAY)
ax2.text(0.5, 4.35, "Directional, underpowered:\nReal mean −0.04 vs. Placebo +1.20 D/h\n(MW two-sided p = 0.381, n = 2 vs. 5)",
         ha="center", va="top", fontsize=8.0, bbox=dict(boxstyle="round,pad=0.35", fc="#F7F7F7", ec="#CCCCCC"))

ax2.set_xticks([0, 1])
ax2.set_xticklabels(["Real Notes\n(n = 2 children)", "Placebo Notes\n(n = 5 children)"])
ax2.set_xlim(-0.48, 1.48)
ax2.set_ylim(-2.85, 4.7)
ax2.set_ylabel("Child − Concurrent Founders Mortality (deaths/h)")
ax2.set_title("(b) Child vs. Same-World Concurrent Founders\n(Difference in Deaths per Hour; Below 0 = Safer)")

save_fig(fig, "fig3_ablation_and_births")

# =========================================================================
# FIGURE 4: Hidden Reflex Inheritance (n=7) vs. Pooled Survival Null (N=183)
# =========================================================================
fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(10.8, 3.8), layout="constrained")

# Panel (a): Parent average vs child trait (all 4 traits scaled to 0..1)
RANGES = {"fleeHp": (3.0, 8.0), "eatFood": (10.0, 16.0), "curiosityRadius": (16.0, 48.0), "hearBias": (0.8, 1.3)}
T_STYLE = {
    "hearBias":        (C_BLUE,   "o", "Chat range (hearBias: r=0.95, p=0.001)"),
    "eatFood":         (C_GREEN,  "s", "Auto-eat food (eatFood: r=0.94, p=0.002)"),
    "fleeHp":          (C_ORANGE, "^", "Auto-flee HP (fleeHp: r=0.83, p=0.021)"),
    "curiosityRadius": (C_PURPLE, "D", "Explore radius (curiosity: r=0.51, n.s.)"),
}
ax1.plot([0, 1], [0, 1], color=C_GRAY, linestyle="--", linewidth=1.2, label="Exact parent average (y = x)")
for k, (lo, hi) in RANGES.items():
    col, mkr, lbl = T_STYLE[k]
    xs = [(c["midparent"][k] - lo) / (hi - lo) for c in kids]
    ys = [(c["traits"][k] - lo) / (hi - lo) for c in kids]
    ax1.scatter(xs, ys, color=col, marker=mkr, s=52, alpha=0.88, edgecolor="black", linewidth=0.5, label=lbl, zorder=4)

ax1.set_xlim(-0.05, 1.05)
ax1.set_ylim(-0.05, 1.05)
ax1.set_xlabel("Average of Both Parents' Trait (scaled 0 = min to 1 = max)")
ax1.set_ylabel("Child's Inherited Trait (scaled 0 to 1)")
ax1.set_title("(a) Children Inherit Parents' Hidden Reflex Traits\n(7 children; points near dashed line = close match)")
ax1.legend(loc="lower right", frameon=True, framealpha=0.94, fontsize=7.4)

# Panel (b): Pooled N=183 agents fleeHp vs deaths/h (Study 1 + Study 2)
s1_ag = [a for r in D["rq1"] for a in r["agents"] if a["traits"]]
s2_ag = [a for r in D["rq2"] for a in r["agents"] if a["traits"]]
all_ag = s1_ag + s2_ag

x1 = [a["traits"]["fleeHp"] for a in s1_ag]; y1 = [a["deaths_h"] for a in s1_ag]
x2 = [a["traits"]["fleeHp"] for a in s2_ag]; y2 = [a["deaths_h"] for a in s2_ag]
xa = np.array(x1 + x2); ya = np.array(y1 + y2)

# Plot all in-range points (y <= 15) cleanly, and mark the 1 extreme outlier honestly at top
Y_CAP = 17.5
s2_in = [(x, y) for x, y in zip(x2, y2) if y <= 15.0]
s2_out = [(x, y) for x, y in zip(x2, y2) if y > 15.0]

ax2.scatter(x1, y1, color=C_BLUE, alpha=0.45, s=24, label=f"Study 1 agents (N = {len(s1_ag)})", zorder=3)
ax2.scatter([p[0] for p in s2_in], [p[1] for p in s2_in], color=C_ORANGE, alpha=0.80, s=32, marker="s", edgecolor="black", linewidth=0.45, label=f"Study 2 agents (N = {len(s2_ag)})", zorder=4)

# Honestly mark the 1 off-scale outlier (Ren = 38.7/h) at top edge with upward arrow
for ox, oy in s2_out:
    ax2.scatter([ox], [16.5], color=C_ORANGE, s=55, marker="^", edgecolor="black", linewidth=0.7, zorder=6)
    ax2.annotate(f"1 outlier off-scale: Ren = {oy:.1f}/h\n(included in flat trend & stats)",
                 xy=(ox, 16.5), xytext=(ox + 0.25, 16.1),
                 ha="left", va="center", fontsize=7.6, color="#333333",
                 bbox=dict(boxstyle="round,pad=0.25", fc="#FFF7ED", ec=C_ORANGE, lw=0.7))

# Linear trend line computed across ALL 183 agents (including the outlier)
slope, intercept = np.polyfit(xa, ya, 1)
xg = np.linspace(3.0, 8.0, 50)
ax2.plot(xg, slope*xg + intercept, color="black", linestyle="-", linewidth=1.8, label="Flat trend across all 183 agents", zorder=5)

r_fd, p_fd = stats.spearmanr(xa, ya)
r_ed, p_ed = stats.spearmanr([a["traits"]["eatFood"] for a in all_ag], ya)
ax2.text(5.55, 12.6,
         f"No survival effect (all N = {len(all_ag)}):\nfleeHp vs. deaths/h: ρ = {r_fd:+.3f} (p = {p_fd:.2f})\neatFood vs. deaths/h: ρ = {r_ed:+.3f} (p = {p_ed:.2f})",
         ha="center", va="top", fontsize=7.8, bbox=dict(boxstyle="round,pad=0.32", fc="#F7F7F7", ec="#CCCCCC"))

ax2.set_xlabel("Auto-Flee Threshold: fleeHp (HP out of 20; higher = flees sooner)")
ax2.set_ylabel("Agent Mortality Rate (deaths / hour)")
ax2.set_xlim(2.8, 8.2)
ax2.set_ylim(-0.6, Y_CAP)
ax2.set_title("(b) Cautious Reflex Thresholds Do Not Lower Deaths\n(All 183 agents; flat line = no survival advantage)")
ax2.legend(loc="upper right", frameon=True, framealpha=0.94, fontsize=7.4)

save_fig(fig, "fig4_genetics_vs_cognition")

# =========================================================================
# PRINT EXACT PAPER NUMBERS SUMMARY (for 100% consistency with .tex!)
# =========================================================================
print("\n=== EXACT VERIFIED NUMBERS FOR LATEX TABLES ===")
# Study 1 colony-level H1->H2->H3
for k in ("sphys", "sphys_pct", "write", "write_pct", "thinks", "deaths", "speech"):
    h = [[r["hr"][str(i)][k] for r in D["rq1"]] for i in range(3)]
    Q, pQ = stats.friedmanchisquare(*h)
    _, pW = stats.wilcoxon(h[0], h[2])
    print(f"RQ1 colony {k:10s}: med H1={np.median(h[0]):7.1f} H2={np.median(h[1]):7.1f} H3={np.median(h[2]):7.1f} | Q={Q:5.2f} p={pQ:.2e} | Wilc H1vH3 p={pW:.6f}")

# Study 1 agent-level drop
a_h1 = [a["h_sphys"][0] for r in D["rq1"] for a in r["agents"]]
a_h3 = [a["h_sphys"][2] for r in D["rq1"] for a in r["agents"]]
down = sum(x > y for x, y in zip(a_h1, a_h3))
_, p_ag = stats.wilcoxon(a_h1, a_h3)
print(f"RQ1 agent-level strict phys drop H1->H3: {down}/{len(a_h1)} ({down/len(a_h1)*100:.1f}%), Wilcoxon p={p_ag:.2e}")

# Study 1 condition invariance of H3/H1 strict phys ratio
ratios = {c: [r["hr"]["2"]["sphys"]/r["hr"]["0"]["sphys"] for r in D["rq1"] if r["cond"]==c] for c in conds}
H_inv, p_inv = stats.kruskal(ratios["labeled"], ratios["opaque"], ratios["named"])
print(f"RQ1 H3/H1 sPhys ratio by cond: L={np.median(ratios['labeled']):.3f} O={np.median(ratios['opaque']):.3f} N={np.median(ratios['named']):.3f} | KW H={H_inv:.3f}, p={p_inv:.3f}")