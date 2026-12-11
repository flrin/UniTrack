import type { ReactNode } from 'react'

/** One panel of a page. It is reached by clicking its category in the sidebar, then the section. */
export interface NavSection {
  id: string
  label: string
  content: ReactNode
}

/** A sidebar button. Its sections are listed under it only while it is the active category. */
export interface NavCategory {
  id: string
  label: string
  sections: NavSection[]
}

/** The first section of the first category: what a page opens on. */
export function defaultSectionId(categories: NavCategory[]): string {
  return categories[0]?.sections[0]?.id ?? ''
}

/** The category that holds the section, or undefined when no category has it. */
export function categoryForSection(
  categories: NavCategory[],
  sectionId: string,
): NavCategory | undefined {
  return categories.find((category) => category.sections.some((section) => section.id === sectionId))
}

/** Keeps the section if it is listed, otherwise falls back to the default (e.g. a section that no longer applies). */
export function resolveSectionId(categories: NavCategory[], sectionId: string): string {
  return categoryForSection(categories, sectionId) ? sectionId : defaultSectionId(categories)
}

/** The section a category opens on when it is clicked. */
export function firstSectionId(category: NavCategory): string {
  return category.sections[0]?.id ?? ''
}
