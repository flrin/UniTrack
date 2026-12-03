/** The private subscription link for the live .ics feed (feature 15). Never the login ID. */
export interface CalendarSubscription {
  calendarToken: string
  /** https://… URL that calendar apps poll. */
  feedUrl: string
  /** The same URL with webcal://, which opens the calendar app's subscribe prompt. */
  webcalUrl: string
}

export type CalendarRole = 'student' | 'teacher'
