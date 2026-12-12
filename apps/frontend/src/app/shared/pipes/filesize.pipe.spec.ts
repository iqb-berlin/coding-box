import { FileSizePipe } from './filesize.pipe';

describe('FileSizePipe', () => {
  const pipe = new FileSizePipe();

  it.each([
    [0, '0 Bytes'],
    [NaN, '0 Bytes'],
    [500, '500 Bytes'],
    [1024, '1 KB'],
    [1500, '1.46 KB'],
    [1024 * 1024, '1 MB'],
    [1024 * 1024 * 1024, '1 GB']
  ])('formats %s bytes as %s', (bytes, expected) => {
    expect(pipe.transform(bytes)).toBe(expected);
  });
});
