#!/usr/bin/env python3
"""Idempotent server configuration for the Darwin experiments (scientific controls).

Configures an existing Minecraft server directory without deleting anything:
  - server.properties: level-seed, difficulty, pvp, spawn-monsters, allow-flight, player-idle-timeout
  - config/paper-world-defaults.yml: phantoms and pillager patrols disabled cleanly
  - datapacks/darwin_counterfactual -> <server-dir>/world/datapacks/darwin_counterfactual

Idempotent: running it twice changes nothing the second time. Existing server
archives (*_archive_*) are never touched. --dry-run prints the planned changes
and writes nothing.

usage: python3 configure_server.py [--server-dir DIR] [--seed SEED] [--difficulty easy|normal|hard]
                                    [--install-datapack] [--dry-run]
"""
import argparse
import os
import re
import shutil
import sys

REPO = os.path.dirname(os.path.abspath(__file__))

# server.properties keys we own: (key, default). --seed / --difficulty override the defaults.
PROPERTIES = [
    ('level-seed', None),
    ('difficulty', 'easy'),
    ('pvp', 'true'),
    ('spawn-monsters', 'true'),
    ('allow-flight', 'true'),
    ('player-idle-timeout', '0'),
]

# paper-world-defaults.yml: flat single-line keys, wherever they are nested.
PAPER_FLAT = {
    'phantoms-do-not-spawn-on-creative-players': 'true',
    'phantoms-spawn-attempt-max-seconds': '0',
    'phantoms-spawn-attempt-min-seconds': '0',
}

# paper-world-defaults.yml: a nested block, patched only inside the block.
PAPER_NESTED = {
    'pillager-patrols': {'disable': 'true', 'spawn-chance': '0'},
}


def parse_args(argv):
    ap = argparse.ArgumentParser(description='idempotent Darwin server configuration')
    ap.add_argument('--server-dir', default=os.environ.get('SERVER_DIR', os.path.join(os.path.expanduser('~'), 'minecraft-server')),
                    help='server directory (server.properties lives inside)')
    ap.add_argument('--seed', default=None, help='level-seed to write (omit: leave the seed as is)')
    ap.add_argument('--difficulty', default=None, choices=['easy', 'normal', 'hard', 'peaceful'],
                    help='difficulty to write (omit: leave as is)')
    ap.add_argument('--install-datapack', action='store_true',
                    help='copy datapacks/darwin_counterfactual into <server-dir>/world/datapacks/')
    ap.add_argument('--dry-run', action='store_true', help='print changes, write nothing')
    return ap.parse_args(argv)


def patch_properties(text, overrides):
    """Return (new_text, {key: value} changed). Keeps every line we do not own untouched."""
    changed = {}
    out = []
    seen = set()
    overrides = dict(overrides)
    for ln in text.splitlines():
        m = re.match(r'^([A-Za-z0-9_.-]+)\s*=(.*)$', ln)
        if m and m.group(1) in overrides:
            key = m.group(1)
            seen.add(key)
            value = overrides[key]
            new = '%s=%s' % (key, value)
            if new != ln:
                changed[key] = value
            out.append(new)
        else:
            out.append(ln)
    for key, value in overrides.items():
        if key not in seen:  # missing keys are added at the end
            out.append('%s=%s' % (key, value))
            changed[key] = value
    return '\n'.join(out) + '\n', changed


def patch_flat_yml(text, key, value):
    """Rewrite 'key: old' -> 'key: value' keeping the original indentation. True when changed."""
    pat = re.compile(r'^(\s*)(%s)\s*:\s*[^\n#]*(#.*)?$' % re.escape(key), re.MULTILINE)
    m = pat.search(text)
    if not m:
        return text, False
    new_line = '%s%s: %s' % (m.group(1), key, value)
    new_text = text[:m.start()] + new_line + text[m.end():]
    return (new_text, new_text != text)


def patch_nested_yml(text, block_name, subs):
    """Set sub-keys inside a 'block_name:' block, keeping indentation. True when anything changed."""
    lines = text.split('\n')
    header = re.compile(r'^(\s*)(%s)\s*:\s*(#.*)?$' % re.escape(block_name))
    changed = False
    for i, ln in enumerate(lines):
        m = header.match(ln)
        if not m:
            continue
        ind = len(m.group(1))
        j = i + 1
        while j < len(lines):
            l = lines[j]
            if l.strip() == '' :
                j += 1
                continue
            lead = len(l) - len(l.lstrip())
            if lead <= ind:
                break
            j += 1
        # lines[i+1:j] belong to the block
        for key, value in subs.items():
            key_pat = re.compile(r'^(\s*)(%s)\s*:\s*[^\n#]*(#.*)?$' % re.escape(key))
            hit = None
            for k in range(i + 1, j):
                km = key_pat.match(lines[k])
                if km:
                    hit = k
                    km_obj = km
                    break
            if hit is None:
                if j == i + 1:  # empty block header without children: give it a child line
                    child = '%s%s: %s' % (' ' * (ind + 2), key, value)
                    lines.insert(i + 1, child)
                else:
                    child = '%s%s: %s' % (' ' * (ind + 2), key, value)
                    lines.insert(j, child)
                changed = True
            else:
                new_line = '%s%s: %s' % (km_obj.group(1), key, value)
                if lines[hit] != new_line:
                    lines[hit] = new_line
                    changed = True
        break  # first matching block only
    return '\n'.join(lines), changed


def datapack_status(server_dir):
    dst = os.path.join(server_dir, 'world', 'datapacks', 'darwin_counterfactual')
    if not os.path.isdir(dst):
        return 'absent'
    probe = os.path.join(dst, 'data', 'darwin_cf', 'recipe', 'cf_kelp_bread.json')
    if not os.path.exists(os.path.join(dst, 'pack.mcmeta')) or not os.path.exists(probe):
        return 'stale'
    return 'installed'


def copy_datapack(server_dir, dry):
    src = os.path.join(REPO, 'datapacks', 'darwin_counterfactual')
    dst_root = os.path.join(server_dir, 'world', 'datapacks')
    dst = os.path.join(dst_root, 'darwin_counterfactual')
    if not os.path.isdir(src):
        return 'ERROR: no datapack source at %s' % src
    status = datapack_status(server_dir)
    if status == 'installed' and not dry:
        return 'datapack already installed, unchanged: %s' % dst
    if dry:
        return 'would %s datapack at %s' % ('refresh' if status != 'absent' else 'install', dst)
    os.makedirs(dst_root, exist_ok=True)
    if os.path.isdir(dst):  # only ever our own copy: archives elsewhere are untouched
        shutil.rmtree(dst)
    shutil.copytree(src, dst)
    return '%s datapack at %s' % ('refreshed' if status != 'absent' else 'installed', dst)


def main(argv):
    args = parse_args(argv)
    server_dir = os.path.abspath(args.server_dir)
    dry = args.dry_run
    print('configure_server: server_dir=%s dry_run=%s' % (server_dir, dry))
    props_path = os.path.join(server_dir, 'server.properties')
    if not os.path.isfile(props_path):
        print('ERROR: no server.properties under %s' % server_dir, file=sys.stderr)
        return 2
    actions = []
    skips = []

    # --- server.properties ---
    overrides = {}
    for key, default in PROPERTIES:
        if key == 'level-seed':
            if args.seed is not None:
                overrides[key] = str(args.seed)
        elif key == 'difficulty':
            if args.difficulty is not None:
                overrides[key] = args.difficulty
        else:
            overrides[key] = default
    with open(props_path, encoding='utf-8') as f:
        ptext = f.read()
    ptext, changed = patch_properties(ptext, overrides)
    if changed:
        actions.append('server.properties: ' + ', '.join('%s=%s' % kv for kv in sorted(changed.items())))
        if not dry:
            with open(props_path, 'w', encoding='utf-8') as f:
                f.write(ptext)
    else:
        skips.append('server.properties already as requested')

    # --- paper-world-defaults.yml (phantoms, patrols) ---
    yml_path = os.path.join(server_dir, 'config', 'paper-world-defaults.yml')
    if os.path.isfile(yml_path):
        with open(yml_path, encoding='utf-8') as f:
            ytext = f.read()
        ytext2 = ytext
        y_changed = False
        for key, value in PAPER_FLAT.items():
            ytext2, ch = patch_flat_yml(ytext2, key, value)
            y_changed = y_changed or ch
        for block_name, subs in PAPER_NESTED.items():
            ytext2, ch = patch_nested_yml(ytext2, block_name, subs)
            y_changed = y_changed or ch
        if y_changed:
            actions.append('config/paper-world-defaults.yml: phantoms and pillager patrols disabled plainly at source')
            if not dry:
                with open(yml_path, 'w', encoding='utf-8') as f:
                    f.write(ytext2)
        else:
            skips.append('paper-world-defaults.yml already as requested')
    else:
        skips.append('no config/paper-world-defaults.yml under %s (vanilla server: gamerules handle phantoms/patrols)' % server_dir)

    # --- datapack ---
    if args.install_datapack:
        msg = copy_datapack(server_dir, dry)
        actions.append('datapack: ' + msg)
    else:
        skips.append('datapack: not requested')

    for s in skips:
        print('skip: ' + s)
    for a in actions:
        print('action: ' + a)
    if dry:
        print('dry-run: nothing written')
    print('CONFIGURE_SERVER DONE (idempotent: rerun any time; archives untouched)')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
