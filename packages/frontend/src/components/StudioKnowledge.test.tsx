// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import StudioMindMap from './StudioMindMap';
import { StudioKnowledgeSetup, StudioReportReader } from './StudioReport';

let host: HTMLDivElement;
let root: Root;
const matchMedia = (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} });
const scrollToSection = vi.fn();
const methods = [
  [HTMLDialogElement.prototype as object, 'showModal'],
  [HTMLDialogElement.prototype as object, 'close'],
  [HTMLElement.prototype as object, 'scrollIntoView'],
] as const;
const originals = methods.map(([object, name]) => Object.getOwnPropertyDescriptor(object, name));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', matchMedia);
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  HTMLElement.prototype.scrollIntoView = scrollToSection;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  methods.forEach(([object, name], index) => {
    const descriptor = originals[index];
    if (descriptor) Object.defineProperty(object, name, descriptor);
    else Reflect.deleteProperty(object, name);
  });
  scrollToSection.mockClear();
  vi.unstubAllGlobals();
});

function click(element: Element | null | undefined) {
  expect(element).toBeTruthy();
  act(() => { element!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
}

function button(text: string) {
  return Array.from(document.querySelectorAll('button')).find(element => element.textContent?.trim() === text);
}

describe('Studio generation and reading interactions', () => {
  it('switches report format and applies an editable template', () => {
    const submit = vi.fn();
    act(() => root.render(<StudioKnowledgeSetup type="reports" busy={false} onClose={vi.fn()} onSubmit={submit} />));
    expect(document.querySelectorAll('input[name="report-template"]')).toHaveLength(8);
    click(document.querySelector('input[value="document"]'));
    click(document.querySelector('input[value="architecture"]'));
    expect(document.querySelector('textarea')?.value).toContain('system boundaries');
    act(() => { document.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ format: 'document', template: 'architecture', tone: 'Technical' }));
  });

  it('jumps to a report section, opens a source excerpt, and records feedback', () => {
    const rate = vi.fn();
    act(() => root.render(<StudioReportReader title="Notebook report" content="Report" data={{ sections: [
      { title: 'Overview', body: 'Overview of findings', refs: [1], components: [] },
      { title: 'Conclusion', body: 'Findings are bounded by the source.', refs: [1], components: [] },
    ] }} references={[{ sourceId: 'source', name: 'Source notes', excerpt: 'Evidence in the notebook' }]}
      onClose={vi.fn()} onFeedback={rate} onRegenerate={vi.fn()} />));
    click(button('Conclusion'));
    expect(button('Conclusion')?.getAttribute('aria-current')).toBe('location');
    expect(scrollToSection).toHaveBeenCalled();
    click(button('[1] Source notes'));
    expect(document.querySelector('[aria-label="Reference"]')?.textContent).toContain('Evidence in the notebook');
    click(button('Good report'));
    expect(rate).toHaveBeenCalledWith('good');
    click(button('Contents'));
    expect(document.querySelector('nav')?.hidden).toBe(true);
  });

  it('supports keyboard branch toggling and sends the selected concept for expansion', () => {
    const expand = vi.fn();
    act(() => root.render(<StudioMindMap title="Map" data={{ nodes: [
      { label: 'Root', parent: -1, detail: 'Overview', refs: [] },
      { label: 'Branch', parent: 0, detail: 'Branch evidence', refs: [] },
      { label: 'Leaf', parent: 1, detail: 'Leaf evidence', refs: [] },
    ] }} references={[]} onClose={vi.fn()} onRegenerate={vi.fn()} onExpand={expand} />));
    const branch = document.querySelector('[aria-label="Branch"]');
    expect(branch?.getAttribute('aria-expanded')).toBe('true');
    act(() => { branch?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(branch?.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[aria-label="Selected concept"]')?.textContent).toContain('Branch evidence');
    click(button('Expand topic'));
    expect(expand).toHaveBeenCalledWith(1);
  });
});
