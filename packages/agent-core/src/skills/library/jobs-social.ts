// SPDX-License-Identifier: AGPL-3.0-only
// Built-in skills: Jobs, Social.
import { asks, LOOK_AND_SEARCH, LOOK_ONLY, never } from './rules'
import type { LibrarySkill } from './types'

export const JOBS_SOCIAL: LibrarySkill[] = [
  // -------------------------------------------------------------------------------------------------------- Jobs
  {
    id: 'find-roles',
    group: 'jobs',
    title: 'Find roles that match me',
    tagline: 'Ten real, open roles with why each fits. It never applies.',
    prompt:
      'Find open {{role}} roles in {{where}} on {{sites|the main job boards and company career pages}}.\n' +
      'Give me a table of the 10 best matches: title, company, location, pay if shown, posted date, link, and one line on why it fits.\n' +
      'Skip duplicates and expired listings. Only read: do not sign in, apply or save anything.',
    params: [
      { key: 'role', label: 'Role', required: true, placeholder: 'Senior product designer' },
      { key: 'where', label: 'Where', default: 'remote or within commuting distance of me' },
      { key: 'sites', label: 'Sites (optional)', placeholder: 'linkedin.com, wellfound.com' },
    ],
    rules: [...LOOK_AND_SEARCH],
    posture: 'ask_first',
    schedule: { frequency: 'weekly', time: '09:00', day: 1, label: 'Every Monday at 9:00' },
  },
  {
    id: 'draft-cover-notes',
    group: 'jobs',
    title: 'Draft cover notes for those roles',
    tagline: 'Short, honest notes from the facts you give. Nothing is sent.',
    prompt:
      'For each of these roles:\n{{roles}}\n' +
      'read the job description and write a short cover note (under 120 words) that uses only facts from this:\n{{about}}\n' +
      'Do not invent experience. Show each note with the role title and link. Do not apply, upload or send anything; I will copy the ones I like.',
    params: [
      { key: 'roles', label: 'Roles or links (one per line)', kind: 'multiline', required: true },
      { key: 'about', label: 'About me (a few lines)', kind: 'multiline', required: true, placeholder: 'Five years in B2B SaaS design. Led the onboarding redesign that cut drop-off by 18%.' },
    ],
    rules: [...LOOK_ONLY, ...never('file_upload')],
    posture: 'ask_first',
  },

  // ------------------------------------------------------------------------------------------------------ Social
  {
    id: 'social-mentions',
    group: 'social',
    title: 'Summarize mentions of me or my brand',
    tagline: 'Praise, complaints and questions, with what to answer first.',
    prompt:
      'Find recent public mentions of {{handle}} on {{where}} from the last week.\n' +
      'Group them as praise, complaints, questions and other. For each group give a count, the three most notable examples with links, and what you would respond to first.\n' +
      'Only read: do not sign in, reply, like, follow or post.',
    params: [
      { key: 'handle', label: 'Brand or handle', required: true, placeholder: '@acme' },
      { key: 'where', label: 'Where', default: 'X, Reddit and Hacker News' },
    ],
    rules: [...LOOK_AND_SEARCH],
    posture: 'ask_first',
    schedule: { frequency: 'weekly', time: '09:00', day: 1, label: 'Every Monday at 9:00' },
  },
  {
    id: 'draft-posts',
    group: 'social',
    title: 'Draft posts for my approval',
    tagline: 'Three drafts to pick from. It types the one you choose and stops.',
    prompt:
      'Write three draft posts for {{platform}} about {{topic}} in a {{tone}} tone, each with a different angle. Show them to me in the chat first.\n' +
      'When I pick one, open {{platform}} and type it into the post box, then stop. Do not press Post. Ask me before posting anything.',
    params: [
      { key: 'topic', label: 'Topic', required: true, placeholder: 'We just shipped dark mode' },
      { key: 'platform', label: 'Platform', default: 'LinkedIn' },
      { key: 'tone', label: 'Tone', default: 'clear and human' },
    ],
    rules: [...asks('post_public', 'send_message', 'submit_form', 'purchase', 'subscribe'), ...never('delete', 'account_change')],
    posture: 'ask_first',
  },
]
