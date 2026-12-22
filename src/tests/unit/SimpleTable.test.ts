import { describe, expect, it } from 'vitest'
import { SimpleTable } from '../../lib/simple-table'

describe('SimpleTable', () => {
  it('formats headers and rows with inferred numeric alignment and field overrides', () => {
    const table = new SimpleTable({
      fields: ['ID', 'NAME', 'DESTINATION', 'CONDITIONS'],
      align: { NAME: 'CENTER' },
      rows: [
        { ID: 1, NAME: 'Family Tree', DESTINATION: 'FamilyTree/{YYYY}', CONDITIONS: 3 },
        { ID: 2, NAME: 'Friends & Family', DESTINATION: 'Friends', CONDITIONS: 2 }
      ]
    })

    expect(table.toString()).toBe(
      'ID        NAME        DESTINATION        CONDITIONS\n'
      + '--  ----------------  -----------------  ----------\n'
      + ' 1    Family Tree     FamilyTree/{YYYY}           3\n'
      + ' 2  Friends & Family  Friends                     2'
    )
  })

  it('adds rows after construction and centers an optional title', () => {
    const table = new SimpleTable({
      title: 'Saved rules',
      fields: ['NAME', 'ID'],
      rows: [{ NAME: 'Tax', ID: 1 }]
    })
    table.addRow({ NAME: 'Friends', ID: 2 })

    expect(table.toString()).toBe(
      'Saved rules\n'
      + 'NAME     ID\n'
      + '-------  --\n'
      + 'Tax       1\n'
      + 'Friends   2'
    )
  })
})
