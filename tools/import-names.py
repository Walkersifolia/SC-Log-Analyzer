"""Maintainer only: compile approved names/short fixed labels from matching data.

Inputs: Chinese localization, English localization, directory of StarBreaker dcb
query TSVs. names/types = EntityClassDefinition.Components[SAttachableComponentParams]
.AttachDef.Localization.Name / .AttachDef.Type; map = StarMapObject.name;
faction = Faction.name. No customer files are scanned by a build or by the app.
"""
from collections import defaultdict
import argparse
import json
from pathlib import Path
import re

root = Path(__file__).resolve().parents[1]
han = re.compile(r'[\u3400-\u9fff]')
unusable = re.compile(r'[\x00-\x1f<>\\{}@]|https?://|\d{10,}|\ufffd|\b(?:WIP|TBD|LOC_EMPTY|PLACEHOLDER)\b', re.I)


def language(path):
    grouped = defaultdict(set)
    with path.open(encoding='utf-8-sig') as f:
        for line in f:
            key, eq, text = line.partition('=')
            if eq:
                grouped[key.partition(',')[0].lower().strip()].add(text.strip())
    return {key: next(iter(values)) for key, values in grouped.items() if len(values) == 1}


def records(folder, name):
    with (folder / (name + '.tsv')).open(encoding='utf-8-sig') as f:
        for line in f:
            r, tab, v = line.strip().partition('\t')
            if tab and '.' in r:
                yield r.split('.', 1)[1].lower(), v.removeprefix('@').lower()


def text_pair(key, zh, en, length=112):
    parts = [re.sub(r'^\d{3}\s+[-－]\s+', '', part.strip()) for part in zh.get(key, '').split(r'\n')]
    cn = next((x for x in parts if han.search(x)), '')
    original = en.get(key, '').replace('\xa0', ' ').strip()
    english = next((x for x in parts if re.search('[a-z]', x, re.I) and not han.search(x)), original)
    if not cn or not english or unusable.search(cn + ' ' + english) or max(len(cn), len(english)) > length:
        return None
    suffix = ' (' + english + ')'
    if cn.casefold().endswith(suffix.casefold()):
        cn = cn[:-len(suffix)].strip()
    if not cn or not han.search(cn) or not re.search('[a-z]', english, re.I):
        return None
    return cn, english


def collect(zh, en, folder):
    vehicles, places, factions = {}, {}, {}
    for k in zh:
        if k.startswith('vehicle_name') and k != 'vehicle_namecomingsoon' and not k.endswith('_short'):
            if pair := text_pair(k, zh, en):
                vehicles[k[12:]] = pair
    types = dict(records(folder, 'types'))
    for code, key in records(folder, 'names'):
        if types.get(code) != 'noitem_vehicle' or not key.startswith(('vehicle_name', 'thecollector_', 'text_scan_')):
            continue
        if code.startswith('salvageabledebris') or 'template' in code or not re.fullmatch(r'[\w-]+', code):
            continue
        if pair := text_pair(key, zh, en):
            vehicles[code] = pair
    for catalog, dest in [('map', places), ('faction', factions)]:
        for code, key in records(folder, catalog):
            if 'template' in code or key.startswith('loc_') or not re.fullmatch(r'[\w-]+', code):
                continue
            if pair := text_pair(key, zh, en):
                dest[code] = pair
                dest.setdefault(key, pair)
    for k in zh:
        if k.endswith('_repui_name') or k.startswith('vehicle_faction'):
            dest = factions
        elif k in ('stanton', 'pyro', 'nyx') or re.fullmatch(r'(?:mission_location_[\w]+_\d+|(?:stanton|pyro|nyx)\d+[a-z]?|ui_pregame_port_\w+_name)', k):
            dest = places
        else:
            continue
        if pair := text_pair(k, zh, en):
            dest.setdefault(k, pair)
    return vehicles, places, factions


def messages(zh, en):
    by_text = defaultdict(set)
    for k, raw in en.items():
        if not (k.startswith(('hints_', 'hud_', 'notification_', 'missionmanager_', 'atc_', 'mg_', 'mb_', 'mission_', 'mobiglas_ui_mission')) or
                re.search(r'(?:_title|_obj(?:ective)?_|_hud_|_notification_|_short_\d+$)', k)):
            continue
        if re.search('desc|dialogue|_long|location_|(^|_)wip|debug|test_', k):
            continue
        cn = zh.get(k, '').split(r'\n')[0].strip()
        if not 3 <= len(raw) <= 270 or not 1 <= len(cn) <= 240 or not han.search(cn) or not re.search('[A-Za-z]', raw):
            continue
        if unusable.search(raw + ' ' + cn) or re.search(r'~(?!action\()|%\w|\[\[|\$\w', raw + ' ' + cn):
            continue
        if re.findall(r'~action\([^)]+\)', raw) != re.findall(r'~action\([^)]+\)', cn):
            continue
        by_text[' '.join(raw.split()).lower()].add(cn)
    return sorted([s, next(iter(v))] for s, v in by_text.items() if len(v) == 1)


def grouped(data):
    names = defaultdict(list)
    for k, v in data.items():
        names[v].append(k)
    return sorted([' '.join(sorted(ids)), *pair] for pair, ids in names.items())


def write_commodities(zh, en, source):
    # ResourceType.__ref is the shop's resourceGUID, not the cargo box entity GUID.
    rows = []
    for line in source:
        match = re.match(r'<ResourceType\.([^\s]+)\s+.*?displayName="@?([^"]*)".*?__ref="([^"]+)"', line)
        if not match:
            continue
        resource, label, guid = match.groups()
        key = label.lower()
        english = en.get(key, '').strip()
        if key.startswith('loc_') or '<' in english:
            english = ''
        name = next((s.strip() for s in zh.get(key, '').split(r'\n') if han.search(s)), '')
        if english and name.lower().endswith(english.lower()):
            name = name[:-len(english)].strip()
        # 部分汉化把英文拼在中文后面，且英文拼法和英文表不同。
        name = re.sub(r'(?<=[\u3400-\u9fff])[A-Z][a-z]+(?: [A-Za-z]+)*$', '', name)
        rows.append([guid.lower(), resource, name, english])
    dest = root / 'src' / 'commodity-data.js'
    with dest.open('w', encoding='utf-8', newline='\n') as out:
        out.write('// tools/import-names.py --commodities：资源 GUID、ResourceType、中文名、英文名。\nexport default [\n')
        for row in sorted(rows, key=lambda r: r[1]):
            out.write('  ' + json.dumps(row, ensure_ascii=False, separators=(',', ':')) + ',\n')
        out.write('];\n')
    print(f'货物资源：{len(rows)} 项，中文词条：{sum(bool(r[2]) for r in rows)} 项。')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ('chinese', 'english', 'index'):
        parser.add_argument(field, type=Path)
    parser.add_argument('--commodities', action='store_true', help='从 Game2.xml 或其中的 ResourceType 行（- 表示标准输入）生成货物表')
    args = parser.parse_args()
    zh, en = language(args.chinese), language(args.english)
    if args.commodities:
        if str(args.index) == '-':
            import sys
            write_commodities(zh, en, sys.stdin)
        else:
            with args.index.open(encoding='utf-8') as source:
                write_commodities(zh, en, source)
        return
    groups = collect(zh, en, args.index)
    if any(len(group) < minimum for group, minimum in zip(groups, (900, 1200, 30))):
        raise ValueError('Incomplete source data')
    fields = dict(zip(('vehicles', 'places', 'factions'), map(grouped, groups)))
    fields['messages'] = messages(zh, en)
    output = root / 'src' / 'localization-data.js'
    assert output.resolve() == output
    lines = ['// 维护者使用 tools/import-names.py 生成。只收录明确名称和不含动态参数的短文本。']
    for name, values in fields.items():
        lines.append(f'export const {name} = [')
        lines.extend('  ' + json.dumps(row, ensure_ascii=False, separators=(',', ':')) + ',' for row in values)
        lines.append('];')
        print(name, len(values), 'names;', sum(len(row[0].split()) for row in values) if name != 'messages' else len(values), 'keys')
    output.write_text('\n'.join(lines) + '\n', encoding='utf-8', newline='\n')


if __name__ == '__main__':
    main()
