import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const script = readFileSync(new URL('../../web/public/supported.js', import.meta.url), 'utf8');

/** A browser, as far as the script looks at one; `without` takes one thing away. */
function visit(without?: 'hasOwn' | 'throwIfAborted' | 'module workers' | 'AbortSignal' | 'webgl2'): { words: string; shown: boolean; mark: string[] } {
  const box = { textContent: '', hidden: true };
  const attributes = new Set<string>();
  class Worker {
    constructor(_url: string, options: { type?: string }) {
      if (without !== 'module workers') void options.type;
      throw new SyntaxError('bad address');
    }
  }
  const signal = { prototype: without === 'throwIfAborted' ? {} : { throwIfAborted: () => undefined } };
  const context = createContext({
    Worker,
    AbortSignal: without === 'AbortSignal' ? undefined : signal,
    document: {
      documentElement: { setAttribute: (name: string) => attributes.add(name) },
      getElementById: () => box,
      createElement: () => ({ getContext: () => (without === 'webgl2' ? null : {}) }),
    },
  });
  runInContext('var window = this;', context);
  if (without === 'hasOwn') runInContext('delete Object.hasOwn', context);
  runInContext(script, context);
  return { words: box.textContent, shown: !box.hidden, mark: [...attributes] };
}

describe('supported.js', () => {
  it('says nothing in a browser that can draw the map', () => {
    expect(visit()).toEqual({ words: '', shown: false, mark: [] });
  });

  it.each(['hasOwn', 'throwIfAborted', 'module workers', 'AbortSignal'] as const)('asks for an update without %s', missing => {
    expect(visit(missing)).toEqual({ words: expect.stringContaining('too old') as string, shown: true, mark: ['data-unsupported'] });
  });

  it('names WebGL when that is what is missing, and lets the list go on', () => {
    expect(visit('webgl2')).toEqual({ words: expect.stringContaining('WebGL 2') as string, shown: true, mark: ['data-no-map'] });
  });

  it('uses only syntax that old browsers know, or they could not show the message', () => {
    expect(script.replace(/\/\*[^]*?\*\/|\/\/.*/g, '')).not.toMatch(/=>|`|\b(const|let|class|async)\b|\?\.|\?\?/);
  });
});
