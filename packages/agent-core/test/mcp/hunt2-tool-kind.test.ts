// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review 2 (providers area): a connector tool that only LOOKS at posts, invites or shares (search_posts, get_post, list_invites) is a read, not "Sends"; the tools that really send or delete stay caught.
import { describe, expect, it } from 'vitest'
import { isReadTool, toolFamily } from '../../src/mcp/tool-family'
import { toolKind } from '../../src/mcp/tool-kind'

const ro = (name: string, extra: { destructiveHint?: boolean } = {}) => ({ name, readOnlyHint: true, ...extra })

describe('a looking verb first, and a read-only claim: the later word is what is looked at', () => {
  it.each(['search_posts', 'get_post', 'list_posts', 'get_post_comments', 'getPost', 'fetch_invite', 'list_invites', 'find_reply', 'read_report', 'get_archive_status', 'count_posts', 'list_messages', 'fetch_page'])('%s reads', (name) => {
    expect(toolKind(ro(name))).toBe('read')
    expect(toolFamily(ro(name))).toBe('read')
    expect(isReadTool(ro(name))).toBe(true)
  })
})

describe('what it guarded is still caught', () => {
  it.each([
    ['send_message', 'send'],
    ['post_message', 'send'],
    ['reply_to_post', 'send'],
    ['delete_post', 'delete'],
    ['remove_member', 'delete'],
    ['invite_user', 'send'],
    ['report_missing_capability', 'send'],
    ['get_and_delete_message', 'delete'],
    ['list_then_send', 'send'],
    ['fetch_and_post', 'send'],
    ['search_or_publish', 'send'],
  ])('%s with a read-only claim is still %s', (name, kind) => {
    expect(toolKind(ro(name))).toBe(kind)
    expect(isReadTool(ro(name))).toBe(false)
  })

  it.each([
    'fetch_forward_message', 'get_share_link', 'get_dm', 'view_dm', 'get_post_to_channel', 'get_post_link', 'fetch_post_export', 'get_post_sync', 'get_post_upload', 'list_publish_queue',
    'get_notify_settings', 'find_broadcast', 'get_invite_user', 'fetch_invite_members', 'get_share_link_info', 'show_send_status', 'get_delete_log', 'find_remove_list',
  ])('%s: an action word anywhere in the name keeps it from being lifted', (name) => {
    expect(toolKind(ro(name)), name).not.toBe('read')
    expect(isReadTool(ro(name)), name).toBe(false)
  })

  it('the money words stay strict even after a looking verb', () => {
    for (const name of ['get_payout', 'get_charge', 'retrieve_refund', 'list_transfer', 'get_purchase']) {
      expect(toolKind(ro(name)), name).toBe('pay')
      expect(isReadTool(ro(name)), name).toBe(false)
    }
  })

  it('without the server saying read-only (or with a destructive hint) the name alone keeps deciding', () => {
    expect(toolKind({ name: 'get_post' })).toBe('send')
    expect(toolKind({ name: 'search_posts' })).toBe('write')
    expect(toolKind({ name: 'get_post', readOnlyHint: true, destructiveHint: true })).toBe('send')
    expect(isReadTool({ name: 'get_post', readOnlyHint: true, destructiveHint: true })).toBe(false)
    expect(isReadTool({ name: 'get_post' })).toBe(false)
  })

  it('a tool that does not start with a looking verb is not rescued', () => {
    for (const name of ['create_post', 'update_post', 'submit_post', 'schedule_post', 'cancel_booking']) expect(isReadTool(ro(name)), name).toBe(false)
  })
})
