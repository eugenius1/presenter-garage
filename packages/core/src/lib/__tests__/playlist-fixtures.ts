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
  uuid: "BBBBBBBB-0000-4000-8000-0000000000FF",
  arrangements: [
    { uuid: "BBBBBBBB-0000-4000-8000-000000000001", name: "Short" },
    { uuid: "BBBBBBBB-0000-4000-8000-000000000002", name: "Long" },
  ],
};

export const TIMER_ACTION = "AAAAAAAA-0000-4000-8000-0000000000A1";
export const TIMER = "AAAAAAAA-0000-4000-8000-0000000000A2";

/**
 * The document, its header "Welcome" of `headerColor` where one is given,
 * holding a countdown timer's action where `headerTimer` is set, as every
 * header of a real ProPresenter 22 workspace does.
 */
export function document({ headerColor, headerTimer }: { headerColor?: Parameters<typeof headerEntry>[1]; headerTimer?: boolean } = {}): Uint8Array {
  const song = presentationEntry({ path: "Libraries/Songs/Be Thou My Vision.pro", location: MAC });
  const header = headerEntry("Welcome", headerColor) as any;
  if (headerTimer) {
    header.header.actions = [
      messageType("rv.data.Action").fromObject({
        uuid: { string: TIMER_ACTION },
        name: "Countdown",
        type: "ACTION_TYPE_TIMER",
        timer: { timer_identification: { parameter_uuid: { string: TIMER }, parameter_name: "Service" }, increment_amount: 1 },
      }),
    ];
  }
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

