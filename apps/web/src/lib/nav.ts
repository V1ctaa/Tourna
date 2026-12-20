// The product's navigation (blueprint section 27). Sections whose stage is not built yet are shown but disabled, so the UI never
// pretends a feature exists. `href` is set only once the page is real.
export interface NavItem { key: string; label: string; href?: string; stage: number; auth?: boolean }
export const NAV: NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', href: '/dashboard', stage: 1, auth: true },
  { key: 'tournaments', label: 'Tournaments', href: '/tournaments', stage: 3 },
  { key: 'games', label: 'Games', stage: 2 },
  { key: 'live', label: 'Live Matches', stage: 4 },
  { key: 'teams', label: 'Teams & Players', stage: 7 },
  { key: 'academy', label: 'Training Academy', stage: 8 },
  { key: 'rankings', label: 'Rankings', stage: 9 },
  { key: 'professional', label: 'Professional', stage: 9 },
  { key: 'events', label: 'Events & Schedule', stage: 3 },
  { key: 'payments', label: 'Payments', stage: 11 },
  { key: 'community', label: 'Community', stage: 10 },
  { key: 'rules', label: 'Rules Library', stage: 2 },
  { key: 'ai', label: 'AI Assistant', stage: 13 },
  { key: 'organisations', label: 'Organisations', href: '/organisations', stage: 1, auth: true },
];
