"""Developer-only importer. Reads a matching global.ini and Data.p4k; never runs in the app.

python tools/import-items.py <global.ini> <Data.p4k> <starbreaker.exe> [--english <english.ini>]
Only compact localized names and exact item class aliases are exported. No paths,
descriptions, gameplay parameters, UI messages, player data or log inputs.
"""
from __future__ import annotations

import argparse
import collections
import json
import os
from pathlib import Path
import re
import subprocess


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'src' / 'items-data.js'
NAME = re.compile(r'^(?:item_?name_?|items_commodities_)([a-z0-9][a-z0-9_\-]*)$', re.I)
HAN = re.compile(r'[\u3400-\u9fff]')
IGNORE = re.compile(r'(^|_)(?:short|description|desc|placeholder|template|debug|dummy|test|wip|tbd|deprecated)(?:_|$)', re.I)
UNSAFE = re.compile(r'[\x00-\x1f\x7f@<>{}\\]|https?://|\b(?:PLACEHOLDER|DEBUG|TBD|WIP|TEST STRING|LOC_EMPTY|PH)\b|占位符|未翻译|未本地化|[A-Za-z]:[/\\]|\d{10,}|\uFFFD', re.I)
KEY = re.compile(r'[a-z0-9][a-z0-9_\-]{1,159}', re.I)


def name_parts(raw):
    lines = [re.sub(r'^\d{3}\s+[-－]\s+(?=\S)', '', part.strip())
             for part in re.split(r'(?:\\r)?\\n', raw)[:2]]
    lines = [part for part in lines if part and len(part) <= 120 and not UNSAFE.search(part)
             and not part.startswith(('[', '【', 'HEI:', 'NDR:'))]
    zh = next((part for part in lines if HAN.search(part)), '')
    en = next((part for part in lines if not HAN.search(part) and re.search('[A-Za-z]', part)), '')
    # A single line may contain the localized and English part together. Keep it
    # as-is; guessing a language boundary can turn a model number into a name.
    if zh and not re.search(r'(?:[。；]|制造商[:：]|物品类型[:：]|尺寸[:：]|功率[:：])', zh):
        return zh, en


def read_names(ini, english=None):
    values = collections.defaultdict(set)
    originals = collections.defaultdict(set)
    if english:
        with english.open(encoding='utf-8-sig') as source:
            for line in source:
                header, eq, body = line.partition('=')
                key = header.partition(',')[0].strip().lower()
                body = body.strip()
                if (eq and NAME.fullmatch(key) and 0 < len(body) <= 120 and re.search('[A-Za-z]', body)
                        and not UNSAFE.search(body) and not HAN.search(body)):
                    originals[key].add(body)
    with ini.open(encoding='utf-8-sig') as source:
        for line in source:
            header, eq, body = line.partition('=')
            key = header.partition(',')[0].strip().lower()
            if not eq or not NAME.fullmatch(key) or IGNORE.search(key):
                continue
            pair = name_parts(body)
            if pair:
                if not pair[1] and len(originals.get(key, ())) == 1:
                    pair = (pair[0], next(iter(originals[key])))
                values[key].add(pair)
    return {key: next(iter(pairs)) for key, pairs in values.items() if len(pairs) == 1}


def read_classes(program, p4k):
    work = ROOT / '.local' / 'v130' / 'items'
    work.mkdir(parents=True, exist_ok=True)
    if work.resolve() != work:
        raise ValueError('Temporary path is not local to the project')
    env = {**os.environ, **{name: str(work) for name in
           ('TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'XDG_CACHE_HOME')}}
    prop = 'EntityClassDefinition.Components[SAttachableComponentParams].AttachDef.Localization.Name'
    result = subprocess.run([str(program.resolve(strict=True)), 'dcb', 'query', '--p4k',
                             str(p4k.resolve(strict=True)), prop], check=True, stdout=subprocess.PIPE,
                            encoding='utf-8', cwd=work, env=env)
    classes = collections.defaultdict(set)
    for line in result.stdout.splitlines():
        entity, sep, key = line.partition('\t')
        if not sep or not entity.startswith('EntityClassDefinition.'):
            continue
        entity = entity.split('.', 1)[1].lower()
        if KEY.fullmatch(entity) and not IGNORE.search(entity):
            classes[entity].add(key.removeprefix('@').lower())
    if not classes:
        raise ValueError('No entity classes in StarBreaker output')
    return classes


def catalog(names, classes):
    # A class reference wins over a similarly-spelled translation key. Never
    # infer an unrelated class from a short name, substring or shared prefix.
    by_name = collections.defaultdict(set)
    aliases = collections.defaultdict(set)
    for key, pair in names.items():
        by_name[pair].add('@' + key)
        short = NAME.fullmatch(key)[1]
        if '_' in short and short not in classes and not key.startswith('items_'):
            aliases[short].add(pair)
    for entity, keys in classes.items():
        if len(keys) != 1:
            continue
        key = next(iter(keys))
        if key in names:
            aliases[entity].add(names[key])
    # Verified on LIVE CL13468618: SF7E_S7's default loadout explicitly mounts
    # this barrel. Its own localization key is LOC_PLACEHOLDER, SubType=Barrel.
    barrel = 'behr_lasercannon_sf7e_barrel_s7'
    if classes.get(barrel) == {'loc_placeholder'} and 'item_namebehr_lasercannon_sf7e_s7' in names:
        zh, en = names['item_namebehr_lasercannon_sf7e_s7']
        aliases[barrel].add((zh + ' 炮管', en + ' Barrel' if en else ''))
    for alias, pairs in aliases.items():
        if len(pairs) == 1:
            by_name[next(iter(pairs))].add(alias)
    return sorted([[' '.join(sorted(keys)), zh, en] for (zh, en), keys in by_name.items()])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ini', type=Path)
    parser.add_argument('p4k', type=Path)
    parser.add_argument('starbreaker', type=Path)
    parser.add_argument('--english', type=Path)
    args = parser.parse_args()
    names = read_names(args.ini, args.english)
    classes = read_classes(args.starbreaker, args.p4k)
    rows = catalog(names, classes)
    if len(rows) < 1000 or OUTPUT.is_symlink() or OUTPUT.parent.resolve() != ROOT / 'src':
        raise ValueError('Incomplete data or unexpected output path')
    compact = (json.dumps(r, ensure_ascii=False, separators=(',', ':')) for r in rows)
    body = '// 维护者使用 tools/import-items.py 生成：精确别名、中文名、可用的英文名。\n'
    body += 'export default [\n' + ''.join('  ' + line + ',\n' for line in compact) + '];\n'
    OUTPUT.write_text(body, encoding='utf-8', newline='\n')
    print(f'{len(rows)} distinct names ({sum(bool(row[2]) for row in rows)} bilingual), '
          f'{len(names)} localization keys, {sum(len(r[0].split()) for r in rows) - len(names)} class aliases')


if __name__ == '__main__':
    main()
