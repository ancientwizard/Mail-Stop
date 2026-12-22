export type SimpleTableAlignment = 'LEFT' | 'RIGHT' | 'CENTER'
export type SimpleTableValue = string | number | null | undefined
export type SimpleTableRow = Record<string, SimpleTableValue>

export interface SimpleTableOptions<Row extends SimpleTableRow> {
  title?: string
  fields: readonly (keyof Row & string)[]
  align?: Partial<Record<keyof Row & string, SimpleTableAlignment>>
  rows?: readonly Row[]
}

export class SimpleTable<Row extends SimpleTableRow = SimpleTableRow> {
  private readonly rows: Row[]

  constructor(private readonly options: SimpleTableOptions<Row>) {
    if (options.fields.length === 0) {
      throw new Error('A simple table requires at least one field')
    }
    if (new Set(options.fields).size !== options.fields.length) {
      throw new Error('Simple table fields must be unique')
    }
    this.rows = [...(options.rows ?? [])]
  }

  addRow(row: Row): this {
    this.rows.push(row)
    return this
  }

  addRows(rows: Iterable<Row>): this {
    for (const row of rows) this.rows.push(row)
    return this
  }

  toString(): string {
    const fields = this.options.fields
    const headers = fields.map(String)
    const values = this.rows.map((row) =>
      fields.map((field) => formatValue(row[field]))
    )
    const widths = fields.map((_, columnIndex) =>
      values.reduce(
        (width, row) => Math.max(width, row[columnIndex].length),
        headers[columnIndex].length
      )
    )
    const aligns = fields.map((field) =>
      this.options.align?.[field] ?? inferAlignment(this.rows, field)
    )
    const lines = [
      formatLine(headers, widths, aligns),
      widths.map((width) => '-'.repeat(width)).join('  '),
      ...values.map((row) => formatLine(row, widths, aligns))
    ]

    if (this.options.title) {
      const tableWidth = Math.max(
        this.options.title.length,
        widths.reduce((total, width) => total + width, 2 * (widths.length - 1))
      )
      lines.unshift(pad(this.options.title, tableWidth, 'CENTER'))
    }
    return lines.join('\n')
  }
}

function inferAlignment<Row extends SimpleTableRow>(
  rows: readonly Row[],
  field: keyof Row & string
): SimpleTableAlignment {
  const values = rows.map((row) => row[field]).filter((value) => value != null)
  return values.length > 0 && values.every((value) =>
    typeof value === 'number' && Number.isFinite(value)
  )
    ? 'RIGHT'
    : 'LEFT'
}

function formatValue(value: SimpleTableValue): string {
  return value == null ? '' : String(value)
}

function formatLine(
  cells: readonly string[],
  widths: readonly number[],
  aligns: readonly SimpleTableAlignment[]
): string {
  return cells.map((cell, index) => {
    const padded = pad(cell, widths[index], aligns[index])
    return index === cells.length - 1 ? padded : padded + '  '
  }).join('').trimEnd()
}

function pad(
  value: string,
  width: number,
  alignment: SimpleTableAlignment
): string {
  const remaining = Math.max(0, width - value.length)
  if (alignment === 'RIGHT') return ' '.repeat(remaining) + value
  if (alignment === 'CENTER') {
    const left = Math.floor(remaining / 2)
    return ' '.repeat(left) + value + ' '.repeat(remaining - left)
  }
  return value + ' '.repeat(remaining)
}
