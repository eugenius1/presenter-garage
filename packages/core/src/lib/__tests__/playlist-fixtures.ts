import { encodeDocument, messageType, type RawDoc } from "../decode";
import type { SongRef } from "../playlist-change";
import { headerEntry, presentationEntry, type ShowLocation } from "../playlists";

/** A presentation playlist document to change: a folder holding a playlist of a header and a song, and an empty playlist at the top. */

const Document = messageType("rv.data.PlaylistDocument");
export const MAC: ShowLocation = { root: "/Users/me/Documents/ProPresenter", platform: "PLATFORM_MACOS" };

export const SUNDAY = "AAAAAAAA-0000-4000-8000-000000000001";
export const LATER = "AAAAAAAA-0000-4000-8000-000000000002";
export const FOLDER = "AAAAAAAA-0000-4000-8000-000000000003";

export const AMAZING: SongRef = {
  path: "Libraries/Songs/Amazing Grace.pro",
  file: "Libraries/Songs/Amazing Grace.pro",
  name: "Amazing Grace",
  arrangements: [
    { uuid: "BBBBBBBB-0000-4000-8000-000000000001", name: "Short" },
    { uuid: "BBBBBBBB-0000-4000-8000-000000000002", name: "Long" },
  ],
};

export function document(): Uint8Array {
  const song = presentationEntry({ path: "Libraries/Songs/Be Thou My Vision.pro", location: MAC });
  const header = headerEntry("Welcome");
  const doc = Document.fromObject({
    type: "TYPE_PRESENTATION",
    root_node: {
      uuid: { string: "CCCCCCCC-0000-4000-8000-000000000000" },
      name: "",
      playlists: {
        playlists: [
          {
            uuid: { string: FOLDER },
            name: "Services",
            type: "TYPE_GROUP",
            playlists: { playlists: [{ uuid: { string: SUNDAY }, name: "Sunday", type: "TYPE_PLAYLIST", items: { items: [header, song] } }] },
          },
          { uuid: { string: LATER }, name: "Later", type: "TYPE_PLAYLIST", items: { items: [] } },
        ],
      },
    },
  });
  return encodeDocument(doc as RawDoc);
}

