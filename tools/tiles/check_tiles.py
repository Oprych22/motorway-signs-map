"""Print the largest tile of every zoom; fail when one is over the limit.

Usage: check_tiles.py <file.pmtiles>
"""
import sys

from pmtiles.reader import MmapSource, all_tiles

LIMIT = 100 * 1024


def main(argv):
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    largest = {}
    with open(argv[1], "rb") as f:
        for (z, x, y), data in all_tiles(MmapSource(f)):
            size, where, count = largest.get(z, (0, None, 0))
            if len(data) > size:
                size, where = len(data), (x, y)
            largest[z] = (size, where, count + 1)
    over = 0
    print("zoom  tiles  largest")
    for z, (size, (x, y), count) in sorted(largest.items()):
        over += size > LIMIT
        print(f"{z:>4} {count:>6}  {size / 1024:6.1f} KB  {z}/{x}/{y}{'  OVER' if size > LIMIT else ''}")
    if over or not largest:
        print(f"Over the limit of {LIMIT // 1024} KB a tile, or no tiles at all", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
