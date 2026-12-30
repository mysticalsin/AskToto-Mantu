"""Names the functions behind offsets of a published framework, from its Breakpad symbol file."""
import bisect
import sys

rows = [line.split() for line in open(sys.argv[2]) if line.strip()]
want = sorted({int(r[1], 16) for r in rows})
files, origins, found, current = {}, {}, {}, None


def inside(start, size):
    i = bisect.bisect_left(want, start)
    return want[i:bisect.bisect_left(want, start + size)]


for raw in open(sys.argv[1], encoding='utf-8', errors='replace'):
    head, _, rest = raw.rstrip('\n').partition(' ')
    if head == 'FILE':
        n, _, name = rest.partition(' ')
        files[int(n)] = name
    elif head == 'INLINE_ORIGIN':
        n, _, name = rest.partition(' ')
        origins[int(n)] = name
    elif head == 'FUNC':
        p = rest.split(' ')
        if p[0] == 'm':
            p = p[1:]
        start, size = int(p[0], 16), int(p[1], 16)
        hits = inside(start, size)
        current = {'name': ' '.join(p[3:]), 'start': start, 'lines': [], 'inline': []} if hits else None
        for h in hits:
            found[h] = current
    elif head in ('PUBLIC', 'STACK', 'MODULE', 'INFO'):
        current = None
        if head == 'MODULE':
            print(raw.strip())
    elif current is not None:
        if head == 'INLINE':
            p = rest.split(' ')
            ranges = [(int(p[i], 16), int(p[i + 1], 16)) for i in range(4, len(p) - 1, 2)]
            current['inline'].append((int(p[0]), int(p[1]), int(p[2]), int(p[3]), ranges))
        else:
            p = rest.split(' ')
            current['lines'].append((int(head, 16), int(p[0], 16), int(p[1]), int(p[2])))


def short(path):
    return path.split('/src/')[-1][-90:]


for label, offset, *note in rows:
    at = int(offset, 16)
    f = found.get(at)
    if not f:
        print(label, offset, '?', ' '.join(note))
        continue
    where = next((f'{short(files.get(n, "?"))}:{line}' for a, s, line, n in f['lines'] if a <= at < a + s), '?')
    chain = sorted((nest, origins.get(o, '?'), line, files.get(n, '?')) for nest, line, n, o, r in f['inline'] if any(a <= at < a + s for a, s in r))
    print(label, offset, f['name'][:150], '|', where)
    for nest, name, line, path in chain:
        print('      inlined', nest, name[:150], '| called at', f'{short(path)}:{line}')
