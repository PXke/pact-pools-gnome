#!/usr/bin/env python3
"""Rebuilds the bundled token logos: icons/tokens/<asset id>.png and lib/tokenLogos.js.

Takes the tokens behind most of the value in Pact's pools, downloads the logo the Pact API names for
each and stores it as a 32 px PNG. Run it from the repository root; it needs Pillow. The extension
itself never downloads a logo.
"""
import io
import json
import pathlib
import time
import urllib.request

from PIL import Image

PACT = 'https://app.pact.fi/api/v1'
TOKEN_COUNT = 48
SIZE = 32
ICONS = pathlib.Path('icons/tokens')
MODULE = pathlib.Path('lib/tokenLogos.js')


def fetch(url):
    request = urllib.request.Request(url, headers={'User-Agent': 'pact-pools-logo-update'})
    return urllib.request.urlopen(request, timeout=60).read(5_000_000)


def tokens_by_pool_value():
    value, token_by_id, cursor = {}, {}, None
    while True:
        page = json.loads(fetch(f'{PACT}/pools?chain=algorand-mainnet&limit=500' + (f'&cursor={cursor}' if cursor else '')))
        for pool in page['data']:
            for side in ('tokenA', 'tokenB'):
                token = pool[side]
                asset_id = str(token['assetId'])
                value[asset_id] = value.get(asset_id, 0) + float(pool.get('tvlUsd') or 0) / 2
                token_by_id[asset_id] = token
        cursor = page['meta']['page'].get('nextCursor')
        if not cursor:
            break
    ranked = sorted(value, key=lambda asset_id: -value[asset_id])
    return [token_by_id[asset_id] for asset_id in ranked if str(token_by_id[asset_id].get('logo', '')).startswith('https://')]


def main():
    tokens = tokens_by_pool_value()[:TOKEN_COUNT]
    for old in ICONS.glob('*.png'):
        old.unlink()
    ICONS.mkdir(parents=True, exist_ok=True)
    for token in tokens:
        image = Image.open(io.BytesIO(fetch(token['logo']))).convert('RGBA')
        side = max(image.size)
        square = Image.new('RGBA', (side, side), (0, 0, 0, 0))
        square.paste(image, ((side - image.width) // 2, (side - image.height) // 2))
        square.resize((SIZE, SIZE), Image.LANCZOS).save(ICONS / f"{token['assetId']}.png", optimize=True)
        time.sleep(0.2)
    ids = sorted((str(token['assetId']) for token in tokens), key=int)
    lines = '\n'.join(f"    '{asset_id}'," for asset_id in ids)
    MODULE.write_text(
        '// Written by tools/update_token_logos.py: the asset ids that have a logo in icons/tokens/.\n'
        f'export const TOKEN_LOGO_IDS = new Set([\n{lines}\n]);\n'
    )
    print(f'{len(ids)} logos written')


if __name__ == '__main__':
    main()
