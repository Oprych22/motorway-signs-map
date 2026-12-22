import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepSigns } from '../../web/src/map/keeper.ts';

function setUp(draw: () => boolean = () => true) {
  const drawing = vi.fn(draw);
  const onFault = vi.fn();
  return { drawing, onFault, signs: keepSigns(drawing, onFault) };
}

describe('keepSigns', () => {
  afterEach(() => vi.restoreAllMocks());

  it('waits for the style, then draws once until something changes', () => {
    const { drawing, signs } = setUp();
    signs.changed();
    signs.sync();
    expect(drawing).not.toHaveBeenCalled();
    signs.styled(true);
    signs.sync();
    signs.sync();
    expect(drawing).toHaveBeenCalledTimes(1);
    signs.changed();
    signs.sync();
    expect(drawing).toHaveBeenCalledTimes(2);
  });

  it('draws again in a new style, which starts without signs', () => {
    const { drawing, signs } = setUp();
    signs.styled(true);
    signs.sync();
    signs.styled(false);
    signs.styled(true);
    signs.sync();
    expect(drawing).toHaveBeenCalledTimes(2);
  });

  it('leaves the map alone while its graphics context is gone', () => {
    const { drawing, signs } = setUp();
    signs.styled(true);
    signs.sync();
    signs.styled(false);
    signs.changed();
    signs.sync();
    expect(drawing).toHaveBeenCalledTimes(1);
    expect(signs.isStyled()).toBe(false);
  });

  it('tries again when there was nothing to draw yet', () => {
    let ready = false;
    const { drawing, signs } = setUp(() => ready);
    signs.styled(true);
    signs.sync();
    ready = true;
    signs.sync();
    signs.sync();
    expect(drawing).toHaveBeenCalledTimes(2);
  });

  it('keeps a fault on the map to itself, and tries again next time', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let broken = true;
    const { drawing, onFault, signs } = setUp(() => {
      if (broken) throw new Error('no style');
      return true;
    });
    signs.styled(true);
    expect(() => signs.sync()).not.toThrow();
    expect(onFault).toHaveBeenCalledTimes(1);
    broken = false;
    signs.sync();
    expect(drawing).toHaveBeenCalledTimes(2);
  });
});
