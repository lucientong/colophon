import { type Artist, applyArtistName, artistIdInput, artistMatches } from "./artists.ts";

export function ArtistFields({
  artist,
  artists,
  update,
  readOnly,
}: {
  artist: Artist;
  artists: Artist[];
  update: (value: Artist) => void;
  readOnly: boolean;
}) {
  const suggestions = readOnly
    ? []
    : artistMatches(artists, artist).filter(
        (a) => a.name !== artist.name || (!artist.id && a.id) || (!artist.aliases && a.aliases),
      );
  return (
    <section className="artist-fields">
      {artist.credit && artist.name !== artist.credit && <p>原署名 · {artist.credit}</p>}
      {suggestions.length > 0 && (
        <div>
          <p>核对艺人后，可沿用之前的名字</p>
          {suggestions.slice(0, 5).map((a) => (
            <button
              type="button"
              key={JSON.stringify([a.name, a.id])}
              onClick={() => update(applyArtistName(artist, a))}
            >
              采用「{a.name}」{a.id && <small>{a.id}</small>}
            </button>
          ))}
        </div>
      )}
      <details>
        <summary>署名与艺人别名 · 仅自己可见</summary>
        <label>
          唱片原始署名
          <input
            name="artist_credit"
            value={artist.credit}
            maxLength={300}
            onChange={(e) => update({ ...artist, credit: e.target.value })}
          />
        </label>
        <label>
          艺人别名
          <input
            name="artist_aliases"
            value={artist.aliases}
            maxLength={500}
            placeholder="多个别名用逗号分隔"
            onChange={(e) => update({ ...artist, aliases: e.target.value })}
          />
        </label>
        <label>
          艺人 ID
          <input
            name="artist_id"
            value={artist.id}
            maxLength={1024}
            placeholder="粘贴艺人页链接，或填 discogs:12345"
            onChange={(e) => update({ ...artist, id: e.target.value })}
            onBlur={() => {
              const id = artistIdInput(artist.id);
              if (id !== artist.id) update({ ...artist, id });
            }}
          />
        </label>
        <p>
          「艺人」是公开展示名。再次扫码时，同一艺人 ID 在收藏中只对应一个名字时，才会自动沿用。支持
          Discogs、MusicBrainz 和 Wikidata。
        </p>
      </details>
    </section>
  );
}
