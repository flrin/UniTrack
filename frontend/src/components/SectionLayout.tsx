import { useState } from 'react'
import SectionSidebar from './SectionSidebar'
import { defaultSectionId, resolveSectionId, type NavCategory } from '../utils/sectionNav'
import './SectionSidebar.css'

interface Props {
  categories: NavCategory[]
}

/**
 * Sidebar plus the page's sections. Every section stays mounted and is only hidden when it is not
 * the one on screen, so polling, drafts and open forms survive a switch, as they did on the long page.
 * Section ids must be unique across all categories.
 */
export default function SectionLayout({ categories }: Props) {
  const [chosenId, setChosenId] = useState<string>(() => defaultSectionId(categories))
  // A section that no longer applies (e.g. electives for a non-elective class) falls back to the default.
  const activeId = resolveSectionId(categories, chosenId)

  return (
    <div className="dashboard-shell">
      <SectionSidebar categories={categories} activeSectionId={activeId} onSelect={setChosenId} />
      <div className="section-content">
        {categories.flatMap((category) => category.sections).map((section) => (
          <div className="section-panel" hidden={section.id !== activeId} key={section.id}>
            {section.content}
          </div>
        ))}
      </div>
    </div>
  )
}
