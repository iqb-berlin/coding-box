import { GeoGebraArchiveRows } from './geogebra-archive-rows';
import type { CodingItem } from './coding-item-builder.service';

describe('GeoGebra worksheet attachments', () => {
  const item: CodingItem = {
    unit_key: 'U',
    unit_alias: 'Unit',
    person_login: 'P',
    person_code: 'C',
    person_group: 'G',
    booklet_name: 'B',
    variable_id: 'V',
    variable_page: '2',
    variable_anchor: 'V',
    value: 'UEsDBA=='
  };

  it('uses the exact archived relative path for every link, including duplicate file names', () => {
    const append = jest.fn();
    const rows = new GeoGebraArchiveRows({ maxBytes: 8, maxFileCount: 2 }, append);
    const path = 'geogebra/P__C__B__U__V__response-9';
    for (const suffix of ['', '-2']) {
      const row = rows.toWorksheetRow(item, 9);
      const name = `${path}${suffix}.ggb`;
      expect(row.value).toEqual({ text: name.split('/').pop(), hyperlink: name });
      expect(append).toHaveBeenLastCalledWith(Buffer.from([80, 75, 3, 4]), name);
    }
    expect(rows.count).toBe(2);
    expect(() => rows.toWorksheetRow(item, 10)).toThrow('Limit');
    expect(append).toHaveBeenCalledTimes(2);
    expect(rows.toWorksheetRow({ ...item, value: 'plain' }, 11).value).toBe('plain');
    expect(item.value).toBe('UEsDBA==');
  });
});
