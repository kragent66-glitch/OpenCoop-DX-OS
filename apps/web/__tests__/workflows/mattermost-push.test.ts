// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import fs from 'fs';
import path from 'path';

type Node = { name: string; type: string; parameters: Record<string, any> };
type Workflow = { nodes: Node[]; connections: Record<string, { main: { node: string }[][] }> };

const workflow = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../../../workflows/mattermost-push.json'), 'utf8'),
) as Workflow;
const node = (name: string) => workflow.nodes.find((n) => n.name === name)
const next = (name: string) => workflow.connections[name]?.main[0].map((c) => c.node)

describe('mattermost-push: the event of a new notification and the schedule as a safety net', () => {
  it('a webhook (POST outbox-notification) reads the notification named by the event subject and joins the existing push path', () => {
    const hook = node('Webhook Notification Event')
    expect(hook?.type).toBe('n8n-nodes-base.webhook')
    expect(hook?.parameters).toMatchObject({ httpMethod: 'POST', path: 'outbox-notification', responseMode: 'onReceived' })
    expect(next('Webhook Notification Event')).toEqual(['Read Notification of Event'])
    // The subject goes in as a query parameter, never into the SQL text.
    const read = node('Read Notification of Event')
    expect(read?.parameters.query).toContain('WHERE id = $1 AND pushed_to_mattermost = false')
    expect(read?.parameters.query).not.toContain('{{')
    expect(read?.parameters.options.queryReplacement).toBe('={{ $json.body.subject }}')
    expect(next('Read Notification of Event')).toEqual(['Has Notifications?'])
  })

  it('the schedule stays, every 15 minutes, on the same poll', () => {
    const cron = workflow.nodes.find((n) => n.type === 'n8n-nodes-base.scheduleTrigger')
    expect(cron?.name).toBe('Cron Every 15 Minutes')
    expect(cron?.parameters.rule.interval).toEqual([{ field: 'minutes', minutesInterval: 15 }])
    expect(next('Cron Every 15 Minutes')).toEqual(['Poll Unpushed Notifications'])
    expect(node('Poll Unpushed Notifications')?.parameters.query).toContain('pushed_to_mattermost = false')
  })

  it('both ways end in the same message, webhook call and mark-as-pushed nodes', () => {
    expect(next('Has Notifications?')).toEqual(['Format Mattermost Message'])
    expect(next('Format Mattermost Message')).toEqual(['POST to Mattermost Webhook'])
    expect(next('POST to Mattermost Webhook')).toEqual(['Mark as Pushed'])
  })
})
