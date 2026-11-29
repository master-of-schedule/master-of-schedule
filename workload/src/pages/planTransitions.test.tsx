// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CurriculumPlan } from '../types';
import { useStore } from '../store';
import { AssignPage } from './AssignPage';
import { HomeroomPage } from './HomeroomPage';

const plan: CurriculumPlan = { grades: [], classNames: ['5а'] };
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  useStore.getState().resetAll();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe.each([
  ['Назначения', AssignPage],
  ['Классные руководители', HomeroomPage],
] as const)('%s page', (title, Page) => {
  it('renders through absent, present, and absent plan states', async () => {
    await act(async () => root.render(<Page plan={null} />));
    expect(host.textContent).toContain('Сначала загрузите учебный план');

    await act(async () => root.render(<Page plan={plan} />));
    expect(host.textContent).toContain(title);

    await act(async () => root.render(<Page plan={null} />));
    expect(host.textContent).toContain('Сначала загрузите учебный план');
  });
});
