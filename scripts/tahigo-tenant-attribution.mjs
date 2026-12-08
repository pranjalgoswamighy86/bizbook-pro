/** Read-only helpers for attributing indirect FK descendants to a Tenant row. */
function quoteIdent(value) { return '"' + String(value).replaceAll('"', '""') + '"' }

export function groupForeignKeyRows(rows) {
  const grouped = new Map()
  for (const row of rows) {
    const key = [row.child_schema, row.child_table, row.constraint_name].join('.')
    if (!grouped.has(key)) grouped.set(key, {
      constraintName: row.constraint_name, childSchema: row.child_schema, childTable: row.child_table,
      parentSchema: row.parent_schema, parentTable: row.parent_table, deleteRule: row.delete_rule, columns: [],
    })
    grouped.get(key).columns.push({ childColumn: row.child_column, parentColumn: row.parent_column, ordinalPosition: Number(row.ordinal_position) })
  }
  return [...grouped.values()].map(edge => ({
    ...edge, columns: edge.columns.sort((a, b) => a.ordinalPosition - b.ordinalPosition),
  }))
}

export function enumerateForeignKeyPaths(foreignKeys, rootTable, options = {}) {
  const maxDepth = options.maxDepth ?? 12
  const maxPathsPerTable = options.maxPathsPerTable ?? 24
  const maxTotalPaths = options.maxTotalPaths ?? 2000
  const adjacency = new Map()
  for (const edge of foreignKeys) {
    if (edge.parentSchema !== 'public' || edge.childSchema !== 'public') continue
    const list = adjacency.get(edge.parentTable) || []
    list.push(edge)
    adjacency.set(edge.parentTable, list)
  }
  const pathsByTable = new Map()
  const truncatedTables = new Set()
  const queue = [{ table: rootTable, edges: [], seen: new Set([rootTable]) }]
  let cursor = 0
  let totalPaths = 0
  while (cursor < queue.length) {
    const current = queue[cursor++]
    if (current.edges.length >= maxDepth) {
      if ((adjacency.get(current.table) || []).some(edge => !current.seen.has(edge.childTable))) truncatedTables.add(current.table)
      continue
    }
    for (const edge of adjacency.get(current.table) || []) {
      if (current.seen.has(edge.childTable)) continue
      const nextEdges = current.edges.concat(edge)
      const paths = pathsByTable.get(edge.childTable) || []
      const signature = nextEdges.map(part => [part.childSchema, part.childTable, part.constraintName].join('.')).join('>')
      if (paths.some(path => path.map(part => [part.childSchema, part.childTable, part.constraintName].join('.')).join('>') === signature)) continue
      if (paths.length >= maxPathsPerTable || totalPaths >= maxTotalPaths) {
        truncatedTables.add(edge.childTable)
        continue
      }
      paths.push(nextEdges)
      pathsByTable.set(edge.childTable, paths)
      totalPaths += 1
      const seen = new Set(current.seen)
      seen.add(edge.childTable)
      queue.push({ table: edge.childTable, edges: nextEdges, seen })
    }
  }
  return { pathsByTable, truncatedTables: [...truncatedTables].sort(), totalPaths }
}

export function buildTenantAttributionSql(tableName, primaryKeyColumns, paths) {
  if (!Array.isArray(paths) || paths.length === 0) throw new Error('At least one Tenant-to-descendant FK path is required')
  if (paths.some(edges => !edges.length || edges[edges.length - 1].childTable !== tableName)) throw new Error('Every FK path must terminate at the requested table')
  const selects = paths.map(edges => {
    let parentAlias = 'tenant'
    const joins = []
    edges.forEach((edge, index) => {
      const childAlias = 'fk' + (index + 1)
      const conditions = edge.columns.map(column => childAlias + '.' + quoteIdent(column.childColumn) + ' = ' + parentAlias + '.' + quoteIdent(column.parentColumn))
      if (conditions.length === 0) throw new Error('FK path contains an edge without columns')
      joins.push('JOIN ' + quoteIdent(edge.childSchema) + '.' + quoteIdent(edge.childTable) + ' AS ' + childAlias + ' ON ' + conditions.join(' AND '))
      parentAlias = childAlias
    })
    const keys = Array.isArray(primaryKeyColumns) && primaryKeyColumns.length
      ? primaryKeyColumns.map(column => parentAlias + '.' + quoteIdent(column))
      : [parentAlias + '.ctid::text']
    return 'SELECT tenant."id" AS tenant_id, ' + keys.join(', ') + ' FROM "public"."Tenant" AS tenant ' + joins.join(' ') + ' WHERE tenant."id" IN ($1, $2)'
  })
  return 'SELECT tenant_id, COUNT(*)::bigint AS count FROM (' + selects.join(' UNION ') + ') AS attributed_rows GROUP BY tenant_id ORDER BY tenant_id'
}

export function describeForeignKeyPath(edges) {
  return edges.map(edge => {
    const parent = edge.parentTable + '.' + edge.columns.map(column => column.parentColumn).join('+')
    const child = edge.childTable + '.' + edge.columns.map(column => column.childColumn).join('+')
    return parent + ' -> ' + child + ' [' + edge.constraintName + ']'
  }).join(' | ')
}