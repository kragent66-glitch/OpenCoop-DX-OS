// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import fs from 'fs';
import path from 'path';

type WorkflowNode = { name: string; parameters: { query?: string; options?: { queryReplacement?: string } } };

describe('officer-reminder error log node', () => {
  it('passes the workflow name and execution id as query parameters, not literal braces', () => {
    const workflowPath = path.resolve(__dirname, '../../../../workflows/officer-reminder.json');
    const workflow = JSON.parse(fs.readFileSync(workflowPath, 'utf8')) as { nodes: WorkflowNode[] };
    const node = workflow.nodes.find((item) => item.name === 'Log Error to Postgres');

    expect(node).toBeDefined();
    const query = node!.parameters.query ?? '';
    expect(query).not.toContain('{{');
    expect(query).toContain('$1');
    // n8n splits queryReplacement on every comma, so the name must not carry commas into the list.
    expect(node!.parameters.options?.queryReplacement).toBe(
      "={{ $json.workflow.name.replace(/,/g, ' ') }},{{ $json.execution.id }}",
    );
  });
});
