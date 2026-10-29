import { describe, expect, it } from 'vitest'
import { errorCode } from './lib.mjs'
import { createStandardUser, isLocalAdministrator, NetCommandError } from './users.mjs'

const ALREADY_MEMBER =
  'System error 1378 has occurred.\r\n\r\nThe specified account name is already a member of the group.'

describe('createStandardUser', () => {
  it('treats a user that net user /add already put into Users as success (System error 1378)', () => {
    const calls: string[][] = []
    const scripted = ((_file: string, args: string[]) => {
      calls.push(args)
      if (args[0] === 'localgroup' && args.includes('/add')) {
        throw Object.assign(new Error('Command failed'), { status: 2, stdout: '', stderr: ALREADY_MEMBER })
      }
      if (args[0] === 'localgroup') {
        return 'Alias name     Users\r\n-----\r\nNT AUTHORITY\\INTERACTIVE\r\nMetis Q&A User\r\nThe command completed successfully.\r\n'
      }
      return ''
    }) as never
    expect(() => createStandardUser('Metis Q&A User', 'pw', scripted)).not.toThrow()
    expect(calls.map((a) => a.slice(0, 2))).toEqual([
      ['user', 'Metis Q&A User'],
      ['localgroup', 'Users'],
      ['localgroup', 'Users']
    ])
  })

  it('still fails when the group add fails and the user is NOT a member, naming stage, status and system error only', () => {
    const scripted = ((_file: string, args: string[]) => {
      if (args[0] === 'localgroup' && args.includes('/add')) {
        throw Object.assign(new Error('Command failed: net localgroup Users secret-name /add'), {
          status: 2,
          stdout: '',
          stderr: 'System error 1387 has occurred.'
        })
      }
      if (args[0] === 'localgroup') return 'Alias name     Users\r\n-----\r\nSomeone Else\r\n'
      return ''
    }) as never
    let error: unknown
    try {
      createStandardUser('Metis Q&A User', 'pw', scripted)
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(NetCommandError)
    expect(errorCode(error)).toBe('NetCommandError:users-group-add:exit2:sys1387')
    expect(String((error as Error).message)).not.toMatch(/secret-name|pw/)
  })

  it('a failed user add carries its stage, never the command line (which holds the password)', () => {
    const scripted = ((_file: string, args: string[]) => {
      throw Object.assign(new Error(`Command failed: net ${args.join(' ')}`), {
        status: 2,
        stdout: '',
        stderr: 'System error 2245 has occurred.\r\n\r\nThe password does not meet the password policy requirements.'
      })
    }) as never
    let error: unknown
    try {
      createStandardUser('Metis Q&A User', 'hunter2-password', scripted)
    } catch (e) {
      error = e
    }
    expect(errorCode(error)).toBe('NetCommandError:user-add:exit2:sys2245')
    expect(JSON.stringify(error)).not.toMatch(/hunter2/)
  })

  it('refuses to run without the in-run password', () => {
    expect(() => createStandardUser('Metis Q&A User', '', (() => '') as never)).toThrow('ACC_PW is not set')
  })
})

describe('isLocalAdministrator', () => {
  const list = (names: string[]) =>
    (() =>
      `Alias name     Administrators\r\n-----\r\n${names.join('\r\n')}\r\nThe command completed successfully.\r\n`) as never
  it('finds a bare or machine-qualified member name, case-insensitively', () => {
    expect(isLocalAdministrator('Metis Q&A User', list(['Administrator', 'runneradmin']))).toBe(false)
    expect(isLocalAdministrator('Metis Q&A User', list(['metis q&a user']))).toBe(true)
    expect(isLocalAdministrator('Metis Q&A User', list(['HOST\\Metis Q&A User']))).toBe(true)
  })
})

describe('powershell51Env', () => {
  it('drops the PSModulePath a pwsh 7 runner step leaks into Windows PowerShell 5.1, whatever its case', async () => {
    const { powershell51Env } = await import('./users.mjs')
    const env = powershell51Env({
      PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules',
      Path: 'C:\\x',
      psmodulepath: 'y'
    })
    expect(Object.keys(env)).toEqual(['Path'])
  })
})
