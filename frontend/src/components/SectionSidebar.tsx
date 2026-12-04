import { categoryForSection, firstSectionId, type NavCategory } from '../utils/sectionNav'

interface Props {
  categories: NavCategory[]
  activeSectionId: string
  onSelect: (sectionId: string) => void
}

/** Left-hand menu. Clicking a category opens its first section and lists its sections under it. */
export default function SectionSidebar({ categories, activeSectionId, onSelect }: Props) {
  const activeCategory = categoryForSection(categories, activeSectionId)

  return (
    <nav className="section-sidebar" aria-label="Sections">
      <ul className="section-sidebar-list">
        {categories.map((category) => {
          const isActive = category.id === activeCategory?.id
          return (
            <li key={category.id}>
              <button
                type="button"
                className={isActive ? 'section-sidebar-button is-active' : 'section-sidebar-button'}
                aria-current={isActive ? 'true' : undefined}
                onClick={() => onSelect(firstSectionId(category))}
              >
                {category.label}
              </button>
              {isActive && category.sections.length > 1 && (
                <ul className="section-sidebar-sublist">
                  {category.sections.map((section) => {
                    const isCurrent = section.id === activeSectionId
                    return (
                      <li key={section.id}>
                        <button
                          type="button"
                          className={
                            isCurrent
                              ? 'section-sidebar-button section-sidebar-sub is-active'
                              : 'section-sidebar-button section-sidebar-sub'
                          }
                          aria-current={isCurrent ? 'true' : undefined}
                          onClick={() => onSelect(section.id)}
                        >
                          {section.label}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
