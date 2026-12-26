"""Build the Windows x64 executable from the locked NuGet packages."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import uuid

root = Path(__file__).resolve().parents[1]


def run(*args):
    subprocess.run(args, cwd=root, check=True)


def embed_notices():
    """Include the licenses of the actual restored packages in the single executable."""
    assets = json.loads((root / 'host/obj/project.assets.json').read_text(encoding='utf-8-sig'))
    framework = next(iter(assets['project']['frameworks'].values()))
    runtime = next(dep for dep in framework['downloadDependencies']
                   if dep['name'] == 'Microsoft.NETCore.App.Runtime.win-x64')
    runtime_version = runtime['version'].strip('[]').split(',')[0]
    webview = next(entry['path'] for entry in assets['libraries'].values()
                   if entry['path'].startswith('microsoft.web.webview2/'))
    packages = {
        f'microsoft.netcore.app.runtime.win-x64/{runtime_version}': ['LICENSE.TXT', 'THIRD-PARTY-NOTICES.TXT'],
        webview: ['LICENSE.txt', 'NOTICE.txt'],
    }
    sections = [(root / name).read_text(encoding='utf-8') for name in ('LICENSE', 'THIRD_PARTY.md')]
    for package, names in packages.items():
        folder = next(Path(p) / package for p in assets['packageFolders'] if (Path(p) / package).is_dir())
        for name in names:
            text = (folder / name).read_text(encoding='utf-8-sig')
            sections.append(f'{package} — {name}\n\n{text}')
    (root / 'obj/notices.txt').write_text('\n\n'.join(sections), encoding='utf-8')


def release_build(project):
    version = json.loads((root / 'package.json').read_text(encoding='utf-8'))['version']
    if not (len(version.split('.')) == 3 and all(s.isascii() and s.isdigit() for s in version.split('.'))):
        raise ValueError('Invalid release version')
    folder = uuid.uuid4().hex
    build = root / '.local/publish' / folder
    release = root / '.local/publication' / ('v' + version)
    target = root / 'dist/SC日志分析器.exe'
    asset = release / 'SC-Log-Analyzer.exe'
    for path in (build, asset, target):
        if path.resolve() != path or (path.is_file() and path.stat().st_nlink != 1):
            raise ValueError('Unexpected release path')
    build.mkdir(parents=True)
    run('dotnet', 'publish', project, '-c', 'Release', '--no-restore', '-o', build)
    run('dotnet', 'run', '--project', 'tools/signing/Signing.csproj', '-c', 'Release',
        '--artifacts-path', '.local/signing-tool', '--', 'sign', folder, version)
    # The updater binds the logical asset name, not the local filename. Both
    # copies are identical; the release body needs no extra metadata.
    release.mkdir(parents=True, exist_ok=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    signed = build / asset.name
    for dest in (asset, target):
        ready = build / ('ready-' + dest.name)
        shutil.copyfile(signed, ready)
        try:
            os.replace(ready, dest)
        except PermissionError:
            if dest == target:
                print('本机程序占用中或不可写，未覆盖。退出后用上面的发布文件替换即可。')
                return
            raise SystemExit(f'文件正在使用或不可写，未替换：{dest}。已验证的签名包保留在 {signed}')
        print('已生成：', dest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sign', action='store_true')
    args = parser.parse_args()
    if args.sign and not (root / '.signing/updates.dpapi').is_file():
        sys.exit('未找到维护者密钥。构建已停止，不会生成新密钥或改用无签名版。')
    if not args.sign and (root / '.signing').exists():
        sys.exit('维护者工作区请使用 --sign，避免用普通构建覆盖签名版。')
    run(sys.executable, 'tools/icon.py')
    project = 'host/Logbook.csproj'
    run('dotnet', 'restore', project, '-r', 'win-x64', '--locked-mode')
    embed_notices()
    if args.sign:
        release_build(project)
    else:
        run('dotnet', 'publish', project, '-c', 'Release', '--no-restore', '-o', 'dist')
