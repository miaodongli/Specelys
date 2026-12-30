"""Produce two independent sps/1 packages outside both the app and the install job."""
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile

root = Path(__file__).resolve().parents[2]
sdk = root / 'sdk'
arrow = sdk / 'examples/arrows'
output = Path(sys.argv[1]).resolve()
output.mkdir(parents=True, exist_ok=True)


def package(manifest, html, worker):
    dest = output / f"{manifest['id']}-{manifest['version']}.tar.gz"
    with tarfile.open(dest, 'w:gz') as archive:
        for name, data in [('sps.json', json.dumps(manifest, ensure_ascii=False).encode()),
                           ('index.html', html.encode()), ('run', worker)]:
            entry = tarfile.TarInfo(name)
            entry.mode = 0o755 if name == 'run' else 0o644
            entry.size = len(data)
            archive.addfile(entry, io.BytesIO(data))
    print(dest.name, dest.stat().st_size)


def text(path):
    return path.read_text(encoding='utf-8')


with tempfile.TemporaryDirectory() as d:
    executable = Path(d) / ('geometry.exe' if os.name == 'nt' else 'geometry')
    compiler = 'clang' if os.name == 'nt' else 'cc'
    args = [compiler, '-O2', '-std=c17', str(arrow / 'geometry.c'), '-o', str(executable)]
    if os.name != 'nt':
        args.append('-lm')
    subprocess.run(args, cwd=d, check=True)
    sdk_source = text(sdk / 'v1.js')
    page = text(arrow / 'layout.html') + '<script>\n' + sdk_source + '\n' + text(arrow / 'editor.js') + '\n</script></body></html>'
    package(json.loads(text(arrow / 'sps.json')), page, executable.read_bytes())

worker = (root / 'bin/worker-test')
if not worker.is_file():
    worker = root / 'bin/worker-test.exe'
entry = {
    'id': 'counter', 'name': 'Counter Lab', 'author': 'SPS tests',
    'description': '合成计数任务', 'protocol': {'min': 1, 'max': 1},
    'permissions': ['compute', 'input'], 'gui': 'index.html', 'worker': 'run',
    'operations': [
        {'id': op, 'title': op, 'description': '计数操作', 'mode': 'action', 'input': {}, 'returns': '状态'}
        for op in ['add', 'calculate', 'cancel_test']
    ],
}
page = text(root / 'tests/native/counter.html').replace('/* SDK */', sdk_source)
for v in ['1.0.0', '1.1.0', '1.2.0']:
    package({**entry, 'version': v}, page, worker.read_bytes())
