// Throwaway: each rule is taken out once, and a test has to notice.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const S = 'src/main/win-security.ts'
const all = 'src/main/win-security.test.ts'
const win = process.platform === 'win32'
const forms = [
  ['the permissions are asked by path', '$acl = $file.GetAccessControl()', "$acl = [IO.File]::GetAccessControl($path, 'Access, Owner')", all],
  ['a cmdlet is back', "$hash = ''\n", "$hash = ''\n$null = ConvertTo-Json 1\n", all],
  ['who may write is not judged', 'trusted = adminContent(await readAclAsync(path))', 'trusted = (await readAclAsync(path))?.sha256 ?? null', all],
  ...(win ? [['the limit is gone', 'if ($file.Length -le ${MAX_TRUSTED_ADMIN_MANAGED_BYTES}) {', 'if ($true) {', all]] : [])
]
let missed = 0
for (const [name, from, to, test] of [
  ['nothing', "let warnedUntrusted = false\n", "let warnedUntrusted = false\n", all],
  ...forms
]) {
  const text = readFileSync(S, 'utf8').replace(/\r\n/g, '\n')
  if (text.split(from).length !== 2) {
    console.log(`WRONG FORM ${name}: the line was not found once`)
    missed++
    continue
  }
  writeFileSync(S, text.replace(from, () => to))
  const run = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', test], { encoding: 'utf8' })
  writeFileSync(S, text)
  const out = `${run.stdout}${run.stderr}`.replace(/\x1b\[[0-9;]*m/g, '')
  const failed = [...out.matchAll(/^\s*FAIL\s+(.*)$/gm)].map((m) => m[1].trim().split(' > ').slice(1).join(' > '))
  if ((run.status === 0) !== (name === 'nothing')) missed++
  console.log(`WRONG FORM ${name}: ${run.status === 0 ? 'all green' : 'noticed'} | ${(out.match(/Tests .*/) ?? [''])[0]} | ${[...new Set(failed)].slice(0, 3).join(' ;; ')}`)
}
console.log(`WRONG FORMS not as expected: ${missed} of ${forms.length + 1}`)
process.exit(missed ? 1 : 0)
