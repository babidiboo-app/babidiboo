// Small pictures are served to the screens as babi-img://music/<kind>/<id> (src/main/app/protocol.ts),
// so the main process fetches them politely and keeps them one day.
import type { PictureUrl } from '@shared/types'

export const coverUrl = (albumId: string): PictureUrl => `babi-img://music/cover/${albumId}`
export const artistPictureUrl = (artistId: string): PictureUrl => `babi-img://music/artist/${artistId}`
