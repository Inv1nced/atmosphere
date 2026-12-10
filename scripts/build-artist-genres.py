"""Build the static Atmosphere lookup from MusicBrainz artist JSONL on stdin."""

import argparse
import json
from pathlib import Path
import re
import sys

SPOTIFY_ARTIST = re.compile(r"https?://open\.spotify\.com/(?:intl-[a-zA-Z-]+/)?artist/([A-Za-z0-9]{22})(?:[/?#].*)?")
MUSICBRAINZ_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
SHARD_COUNT = 64


def spotify_ids(artist):
    for relation in artist["relations"]:
        if relation.get("target-type") != "url" or relation.get("ended"):
            continue
        match = SPOTIFY_ARTIST.fullmatch(relation["url"]["resource"])
        if match:
            yield match[1]


def genres_for(artist):
    votes = {}
    for genre in artist["genres"]:
        name = genre["name"].strip()
        count = genre["count"]
        if 0 < len(name) <= 100 and isinstance(count, int) and count > 0:
            votes[name] = max(votes.get(name, 0), count)
    names = sorted(votes, key=lambda name: (-votes[name], name))
    if len(names) > 1 and votes[names[0]] == votes[names[1]]:
        tied = [name for name in names if votes[name] == votes[names[0]]]
        return [None, *tied] if len(tied) <= 16 else []
    return names[:3]


def build_index(lines):
    entries = {}
    ambiguous_ids = set()
    for line in lines:
        if b"open.spotify.com/" not in line:
            continue
        artist = json.loads(line)
        mbid = artist["id"]
        if not MUSICBRAINZ_ID.fullmatch(mbid):
            continue
        ids = set(spotify_ids(artist))
        if not ids:
            continue
        genres = genres_for(artist)
        for spotify_id in ids - ambiguous_ids:
            previous = entries.get(spotify_id)
            if previous and previous[0] != mbid:
                del entries[spotify_id]
                ambiguous_ids.add(spotify_id)
            else:
                entries[spotify_id] = [mbid, *genres]
    return {spotify_id: entry for spotify_id, entry in entries.items() if len(entry) > 1}, len(ambiguous_ids)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="directory for the 64 JSON files")
    args = parser.parse_args()
    entries, ambiguous = build_index(sys.stdin.buffer)
    if not entries:
        parser.error("no Spotify artist profiles with a distinct positive genre were found")

    shards = [{} for _ in range(SHARD_COUNT)]
    for spotify_id, entry in sorted(entries.items()):
        shard = sum(map(ord, spotify_id)) % SHARD_COUNT
        shards[shard][spotify_id] = entry
    args.output.mkdir(parents=True, exist_ok=True)
    for shard, data in enumerate(shards):
        dest = args.output / f"{shard:02x}.json"
        staged = dest.with_suffix(".tmp")
        staged.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        staged.replace(dest)
    print(f"{len(entries)} artist profiles, {ambiguous} conflicting Spotify IDs skipped")


if __name__ == "__main__":
    main()
