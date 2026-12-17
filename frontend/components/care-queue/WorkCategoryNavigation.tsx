'use client';

import {
  ClipboardList,
  HeartHandshake,
  PhoneCall,
  Search,
  ShieldAlert,
  Stethoscope,
  UserPlus,
  XCircle,
} from 'lucide-react';
import type { QuickScope, WorkCategory } from './types';

type CategoryItem = {
  id: WorkCategory;
  label: string;
  count: number;
};

type WorkCategoryNavigationProps = {
  search: string;
  onSearchChange: (value: string) => void;
  scope: QuickScope;
  onScopeChange: (scope: QuickScope) => void;
  showMyWork: boolean;
  myWorkCount: number;
  activeCategory: WorkCategory;
  onCategoryChange: (category: WorkCategory) => void;
  categories: CategoryItem[];
  scopeCounts: {
    ALL: number;
    ACT_NOW: number;
    DUE_TODAY: number;
    MY_WORK: number;
  };
};

const CATEGORY_ICONS: Record<WorkCategory, typeof ClipboardList> = {
  ENROLLMENT: UserPlus,
  REVIEWS: HeartHandshake,
  CARE_TASKS: ClipboardList,
  CALLBACKS: PhoneCall,
  ESCALATIONS: ShieldAlert,
  SERVICES: Stethoscope,
};

export function WorkCategoryNavigation({
  search,
  onSearchChange,
  scope,
  onScopeChange,
  showMyWork,
  myWorkCount,
  activeCategory,
  onCategoryChange,
  categories,
  scopeCounts,
}: WorkCategoryNavigationProps) {
  return (
    <section className="card glass section page-enter worklist-nav-card">
      <div className="worklist-toolbar">
        <label className="coordinator-search worklist-search">
          <Search size={16} />
          <input
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Search patient, MRN, task, condition, status or service reason…"
            aria-label="Search coordinator worklist"
          />
          <button
            type="button"
            onClick={() => onSearchChange('')}
            aria-label="Clear search"
            disabled={!search}
          >
            <XCircle size={15} />
          </button>
        </label>

        <div className="worklist-scope-pills" role="group" aria-label="Quick worklist scope">
          <button
            type="button"
            className={`worklist-scope-pill ${scope === 'ALL' ? 'active' : ''}`}
            onClick={() => onScopeChange('ALL')}
          >
            All work <span>{scopeCounts.ALL}</span>
          </button>
          <button
            type="button"
            className={`worklist-scope-pill ${scope === 'ACT_NOW' ? 'active' : ''}`}
            onClick={() => onScopeChange('ACT_NOW')}
          >
            Act now <span>{scopeCounts.ACT_NOW}</span>
          </button>
          <button
            type="button"
            className={`worklist-scope-pill ${scope === 'DUE_TODAY' ? 'active' : ''}`}
            onClick={() => onScopeChange('DUE_TODAY')}
          >
            Due today <span>{scopeCounts.DUE_TODAY}</span>
          </button>
          {showMyWork && (
            <button
              type="button"
              className={`worklist-scope-pill ${scope === 'MY_WORK' ? 'active' : ''}`}
              onClick={() => onScopeChange('MY_WORK')}
            >
              My work <span>{myWorkCount}</span>
            </button>
          )}
        </div>
      </div>

      <div
        className="worklist-category-tabs"
        role="tablist"
        aria-label="Coordinator work categories"
      >
        {categories.map((category) => {
          const Icon = CATEGORY_ICONS[category.id];
          const isActive = activeCategory === category.id;
          return (
            <button
              key={category.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`worklist-category-tab ${isActive ? 'active' : ''} ${
                category.count > 0 ? 'has-items' : ''
              }`}
              onClick={() => onCategoryChange(category.id)}
            >
              <Icon size={15} />
              <span>{category.label}</span>
              <span className="worklist-category-count">{category.count}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
