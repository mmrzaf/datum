/** What a line of the portrait is about. */
export const PORTRAIT_THEMES = ['now', 'mind', 'matters', 'self'] as const
export type PortraitTheme = (typeof PORTRAIT_THEMES)[number]

export interface PortraitLine {
  id: string
  theme: PortraitTheme
  /** Written to the owner: "You…". */
  text: string
  /** The owner's own words it stands on, newest first. */
  evidence: Array<{ sourceId: string; quote: string; at: string }>
  updatedAt: string
}

export interface Portrait {
  lines: PortraitLine[]
  /** Notes kept since it was last written. */
  unread: number
  refreshing: boolean
  updatedAt: string | null
}
