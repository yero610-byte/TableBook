"""Minimal QR Code encoder (byte mode, error correction level M, versions 1-10).

Standard library only. Used by the LAN pilot server to render table QR codes
as SVG, so table links never have to be sent to an online QR generator.
The algorithm follows ISO/IEC 18004 (structure based on Project Nayuki's
public-domain reference implementation).
"""

# Per version (index = version): total codewords, EC codewords per block, number of blocks (level M)
_TOTAL = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346]
_EC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26]
_BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5]
_ALIGN = [None, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
          [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]]
MAX_VERSION = 10


def _gf_mul(x, y):
    z = 0
    for i in reversed(range(8)):
        z = (z << 1) ^ ((z >> 7) * 0x11D)
        z ^= ((y >> i) & 1) * x
    return z


def _rs_divisor(degree):
    result = [0] * (degree - 1) + [1]
    root = 1
    for _ in range(degree):
        for j in range(degree):
            result[j] = _gf_mul(result[j], root)
            if j + 1 < degree:
                result[j] ^= result[j + 1]
        root = _gf_mul(root, 0x02)
    return result


def _rs_remainder(data, divisor):
    result = [0] * len(divisor)
    for b in data:
        factor = b ^ result.pop(0)
        result.append(0)
        for i, coef in enumerate(divisor):
            result[i] ^= _gf_mul(coef, factor)
    return result


def _data_capacity(version):
    return _TOTAL[version] - _EC_PER_BLOCK[version] * _BLOCKS[version]


def _encode_data(payload, version):
    bits = []

    def put(value, length):
        bits.extend((value >> i) & 1 for i in reversed(range(length)))

    put(0b0100, 4)                                  # byte mode
    put(len(payload), 8 if version < 10 else 16)    # character count
    for b in payload:
        put(b, 8)
    capacity = _data_capacity(version) * 8
    put(0, min(4, capacity - len(bits)))            # terminator
    put(0, (-len(bits)) % 8)
    data = [int("".join(map(str, bits[i:i + 8])), 2) for i in range(0, len(bits), 8)]
    pad = 0xEC
    while len(data) < _data_capacity(version):
        data.append(pad)
        pad ^= 0xEC ^ 0x11
    return data


def _add_ecc_and_interleave(data, version):
    num_blocks = _BLOCKS[version]
    ecc_len = _EC_PER_BLOCK[version]
    raw = _TOTAL[version]
    num_short = num_blocks - raw % num_blocks
    short_len = raw // num_blocks
    divisor = _rs_divisor(ecc_len)
    blocks, k = [], 0
    for i in range(num_blocks):
        dat_len = short_len - ecc_len + (0 if i < num_short else 1)
        dat = data[k:k + dat_len]
        k += dat_len
        ecc = _rs_remainder(dat, divisor)
        if i < num_short:
            dat = dat + [0]
        blocks.append(dat + ecc)
    result = []
    for i in range(len(blocks[0])):
        for j, block in enumerate(blocks):
            if i != short_len - ecc_len or j >= num_short:
                result.append(block[i])
    return result


class _Matrix:
    def __init__(self, version):
        self.version = version
        self.size = version * 4 + 17
        self.modules = [[False] * self.size for _ in range(self.size)]
        self.function = [[False] * self.size for _ in range(self.size)]

    def set_function(self, x, y, dark):
        self.modules[y][x] = bool(dark)
        self.function[y][x] = True

    def draw_function_patterns(self):
        n = self.size
        for i in range(n):
            self.set_function(6, i, i % 2 == 0)
            self.set_function(i, 6, i % 2 == 0)
        for cx, cy in ((3, 3), (n - 4, 3), (3, n - 4)):
            for dy in range(-4, 5):
                for dx in range(-4, 5):
                    x, y = cx + dx, cy + dy
                    if 0 <= x < n and 0 <= y < n:
                        self.set_function(x, y, max(abs(dx), abs(dy)) not in (2, 4))
        pos = _ALIGN[self.version]
        last = len(pos) - 1
        for i, ay in enumerate(pos):
            for j, ax in enumerate(pos):
                if (i, j) in ((0, 0), (0, last), (last, 0)):
                    continue
                for dy in range(-2, 3):
                    for dx in range(-2, 3):
                        self.set_function(ax + dx, ay + dy, max(abs(dx), abs(dy)) != 1)
        self.draw_format(0)
        self.draw_version()

    def draw_format(self, mask):
        data = (0 << 3) | mask          # level M format bits = 00
        rem = data
        for _ in range(10):
            rem = (rem << 1) ^ ((rem >> 9) * 0x537)
        bits = ((data << 10) | rem) ^ 0x5412
        bit = lambda i: (bits >> i) & 1
        n = self.size
        for i in range(6):
            self.set_function(8, i, bit(i))
        self.set_function(8, 7, bit(6))
        self.set_function(8, 8, bit(7))
        self.set_function(7, 8, bit(8))
        for i in range(9, 15):
            self.set_function(14 - i, 8, bit(i))
        for i in range(8):
            self.set_function(n - 1 - i, 8, bit(i))
        for i in range(8, 15):
            self.set_function(8, n - 15 + i, bit(i))
        self.set_function(8, n - 8, True)  # dark module

    def draw_version(self):
        if self.version < 7:
            return
        rem = self.version
        for _ in range(12):
            rem = (rem << 1) ^ ((rem >> 11) * 0x1F25)
        bits = (self.version << 12) | rem
        for i in range(18):
            b = (bits >> i) & 1
            a, c = self.size - 11 + i % 3, i // 3
            self.set_function(a, c, b)
            self.set_function(c, a, b)

    def draw_codewords(self, codewords):
        n = self.size
        i, total = 0, len(codewords) * 8
        right = n - 1
        while right >= 1:
            if right == 6:
                right = 5
            for vert in range(n):
                for j in range(2):
                    x = right - j
                    upward = ((right + 1) & 2) == 0
                    y = n - 1 - vert if upward else vert
                    if not self.function[y][x] and i < total:
                        self.modules[y][x] = bool((codewords[i >> 3] >> (7 - (i & 7))) & 1)
                        i += 1
            right -= 2

    def apply_mask(self, mask):
        conditions = [
            lambda x, y: (x + y) % 2 == 0,
            lambda x, y: y % 2 == 0,
            lambda x, y: x % 3 == 0,
            lambda x, y: (x + y) % 3 == 0,
            lambda x, y: (x // 3 + y // 2) % 2 == 0,
            lambda x, y: x * y % 2 + x * y % 3 == 0,
            lambda x, y: (x * y % 2 + x * y % 3) % 2 == 0,
            lambda x, y: ((x + y) % 2 + x * y % 3) % 2 == 0,
        ]
        cond = conditions[mask]
        for y in range(self.size):
            for x in range(self.size):
                if not self.function[y][x] and cond(x, y):
                    self.modules[y][x] = not self.modules[y][x]

    def penalty(self):
        """ISO/IEC 18004 mask penalty (rules N1-N4), as in the reference implementation."""
        n, m = self.size, self.modules
        result = 0

        def add_history(run_length, history):
            if history[0] == 0:
                run_length += n  # light border before the first run
            history.pop()
            history.insert(0, run_length)

        def count_patterns(history):
            k = history[1]
            core = k > 0 and history[2] == history[4] == history[5] == k and history[3] == k * 3
            return ((1 if core and history[0] >= k * 4 and history[6] >= k else 0) +
                    (1 if core and history[6] >= k * 4 and history[0] >= k else 0))

        def terminate_and_count(run_color, run_length, history):
            if run_color:
                add_history(run_length, history)
                run_length = 0
            add_history(run_length + n, history)  # light border after the last run
            return count_patterns(history)

        lines = [row for row in m] + [[m[y][x] for y in range(n)] for x in range(n)]
        for line in lines:
            run_color, run_length, history = False, 0, [0] * 7
            for v in line:
                if v == run_color:
                    run_length += 1
                    if run_length == 5:
                        result += 3                      # N1
                    elif run_length > 5:
                        result += 1
                else:
                    add_history(run_length, history)
                    if not run_color:
                        result += count_patterns(history) * 40   # N3
                    run_color, run_length = v, 1
            result += terminate_and_count(run_color, run_length, history) * 40
        for y in range(n - 1):
            for x in range(n - 1):
                if m[y][x] == m[y][x + 1] == m[y + 1][x] == m[y + 1][x + 1]:
                    result += 3                          # N2
        dark = sum(v for row in m for v in row)
        total = n * n
        k = (abs(dark * 20 - total * 10) + total - 1) // total - 1
        return result + k * 10                           # N4


def encode(text):
    """Return the module matrix (list of rows of bools) for `text`."""
    payload = text.encode("utf-8")
    for version in range(1, MAX_VERSION + 1):
        if len(payload) + 2 + (1 if version >= 10 else 0) <= _data_capacity(version):
            break
    else:
        raise ValueError("text too long for QR versions 1-%d" % MAX_VERSION)
    codewords = _add_ecc_and_interleave(_encode_data(payload, version), version)
    best, best_score = None, None
    for mask in range(8):
        qr = _Matrix(version)
        qr.draw_function_patterns()
        qr.draw_codewords(codewords)
        qr.apply_mask(mask)
        qr.draw_format(mask)
        score = qr.penalty()
        if best_score is None or score < best_score:
            best, best_score = qr, score
    return best.modules


def to_svg(text, border=4, dark="#111111", light="#FFFFFF"):
    modules = encode(text)
    n = len(modules)
    size = n + border * 2
    parts = []
    for y, row in enumerate(modules):
        for x, v in enumerate(row):
            if v:
                parts.append("M%d,%dh1v1h-1z" % (x + border, y + border))
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {s} {s}" width="{w}" height="{w}" '
            'shape-rendering="crispEdges" role="img" aria-label="QR">'
            '<rect width="100%" height="100%" fill="{light}"/><path fill="{dark}" d="{d}"/></svg>'
            ).format(s=size, w=size * 6, light=light, dark=dark, d="".join(parts))
