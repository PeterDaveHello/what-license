import { expect, test } from '@playwright/test'
import { licenses } from '../src/data/licenses.generated'

const mit = licenses.find((entry) => entry.licenseId === 'MIT')?.text
if (!mit) throw new Error('Missing MIT license fixture')
const gpl = licenses.find((entry) => entry.licenseId === 'GPL-3.0-only')?.text
if (!gpl) throw new Error('Missing GPL-3.0-only license fixture')
const mspl = licenses.find((entry) => entry.licenseId === 'MS-PL')?.text
if (!mspl) throw new Error('Missing MS-PL license fixture')

const spdx = 'SPDX-License-Identifier: MIT'
const asserted = '(`\nSPDX-License-Identifier: Apache-2.0\n` as const);'
const comment = '// SPDX-License-Identifier: MIT\n'
const gplGrant = 'This project is licensed under GPL-3.0-only.\n\n' + gpl
const cases: {
  name: string
  input: string
  expected:
    | 'restricted'
    | 'unknown'
    | 'incomplete'
    | 'Exact'
    | 'Likely'
    | 'match'
    | 'gnu-project-conflict'
  licenseId?: string
}[] = [
  {
    name: 'SPDX rights follow-up negated group after an unrelated instruction',
    input: `/* ${spdx} */\nconst value = 1; /* You are not allowed to copy this buffer\nIt is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software. */`,
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up denied grant after an unrelated instruction',
    input:
      spdx +
      '\nYou are not allowed to copy this buffer\nThe claim that you may copy this software\nand you may distribute this software is false.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up denied grant after a positive permission',
    input:
      mit +
      '\nYou are allowed to distribute this software\nIt is false that you may\ncopy this software.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up open qualifier before a denied claim',
    input: `/* ${spdx} */\nconst value = 1; /* If\nIt is false that you may\ncopy this software. */`,
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up negated group after an implementation object',
    input:
      spdx +
      '\nYou are not allowed to modify this software cache\nIt is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software.',
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up denied grant after an implementation object',
    input: `/* ${spdx} */\nconst value = 1; /* You are not allowed to modify this software cache\nThe claim that you may copy this software\nand you may distribute this software is false. */`,
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up object tail before an independent grant',
    input:
      mit +
      '\nYou are not allowed to modify this software\ncache and you may use this software.',
    expected: 'Likely',
  },
  {
    name: 'SPDX rights follow-up independent claim after an implementation denial',
    input:
      mit +
      '\nIt is false that you may modify this software cache\nIt is false that you may\ncopy this software.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up object tail before an independent condition',
    input: `/* ${spdx} */\nconst value = 1; /* You are not allowed to modify this software\ncache and if you are not allowed to copy this software, contact the author. */`,
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up third-party conjunction before a line break',
    input: `/* ${spdx} */\nconst value = 1; /* Third-party notices:\nYou may distribute our software and\nyou are not allowed to copy this software. */`,
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up wrapped grant after a denied claim',
    input:
      spdx +
      '\nThe claim that you may copy this software\nand you may distribute this software is false\nYou may use\nthis software.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up independent wrapped negated groups',
    input:
      spdx +
      '\n' +
      Array.from(
        { length: 3 },
        () =>
          'It is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software\nYou may use\nthis software',
      ).join('\n') +
      '.',
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up project denial after a third-party grant',
    input: `/* ${spdx} */\nconst value = 1; /* Third-party notices:\nYou may distribute this software and you are not allowed to copy our software. */`,
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up weak denial after a wrapped project grant',
    input:
      mit +
      '\nThird-party notices:\nYou may distribute our software\nand you are not allowed to copy this software.',
    expected: 'Likely',
  },
  {
    name: 'SPDX rights follow-up title after a wrapped negated prohibition',
    input: `/* ${spdx} */\nconst value = 1; /* It is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software\nMIT License */`,
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up independent grant after a wrapped denied claim',
    input:
      spdx +
      '\nThe claim that you may copy this software\nand you may distribute this software is false\nYou may use this software.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up commercial adverb after a denied right',
    input: spdx + '\nYou are not allowed to use this software commercially.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up public adverb in a source comment',
    input: `/* ${spdx} */\nconst value = 1; /* You are not allowed to distribute this software publicly. */`,
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up denied adverb-qualified grant',
    input: `/* ${spdx} */\nconst value = 1; /* It is not true that you may use this software commercially. */`,
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up copyright after a wrapped denied grant',
    input:
      spdx +
      '\nThe claim that you may copy this software\nand you may distribute this software is false\nCopyright (c) 2026 Example Authors',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up copyright after a wrapped negated prohibition',
    input: `/* ${spdx} */\nconst value = 1; /* It is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software\nCopyright (c) 2026 Example Authors */`,
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up third-party denial and a project grant',
    input:
      spdx +
      '\nThird-party notices:\nYou are not allowed to copy this software and you may distribute our software.',
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up copyright after an asserted denial',
    input:
      spdx +
      '\nYou are not allowed to modify this software\nCopyright (c) 2026 Example Authors',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up project rights object with a weak complement',
    input:
      spdx +
      '\nThird-party notices:\nYou are not allowed to distribute our software with this software.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up third-party object with a project complement',
    input: `/* ${spdx} */\nconst value = 1; /* Third-party notices:\nYou are not allowed to use this software in our project. */`,
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up denied exclusive grant after a complement',
    input:
      spdx +
      '\nIt is not true that you may copy this software in binary form only for personal use.',
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up place qualifier does not make a grant exclusive',
    input: `/* ${spdx} */\nconst value = 1; /* It is not true that you may copy this software in binary form for personal use within only licensed environments. */`,
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up wrapped implementation object',
    input: spdx + '\nYou are not allowed to modify this software\ncache.',
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up wrapped implementation object in a denied grant',
    input: `/* ${spdx} */\nconst value = 1; /* It is false that you may modify this software\ncache. */`,
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up long wrapped condition',
    input:
      spdx +
      '\nIf ' +
      Array.from(
        { length: 4 },
        () => 'you are not allowed to copy this software',
      ).join('\nand ') +
      ', contact the author.',
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up condition does not hide an independent restriction',
    input:
      spdx +
      '\nIf you are not allowed to copy this software\nand you are not permitted to distribute this software,\nyou are not permitted to modify this project.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up copyright preserves third-party ownership',
    input:
      mit +
      '\nThird-party notices:\nCopyright (c) 2026 Example Authors\nThe claim that you may copy this software\nand you may distribute this software is false.',
    expected: 'match',
  },
  {
    name: 'SPDX rights follow-up copyright does not hide a project restriction',
    input:
      mit +
      '\nThird-party notices:\nCopyright (c) 2026 Example Authors\nThe claim that you may copy this project\nand you may distribute this project is false.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up copyright before a wrapped negated prohibition',
    input:
      spdx +
      '\nCopyright (c) 2026 Example Authors\nIt is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software.',
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up copyright before a wrapped denied grant',
    input: `/* ${spdx} */\nconst value = 1; /* Copyright (c) 2026 Example Authors\nThe claim that you may copy this software\nand you may distribute this software is false. */`,
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up false grant split before its action',
    input: spdx + '\nIt is false that you may\ncopy this software.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up incorrect passive grant split before its modal',
    input: `/* ${spdx} */\nconst value = 1; /* It is incorrect that this software\ncan be copied. */`,
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up wrapped denial of prohibitions',
    input:
      spdx +
      '\nIt is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software.',
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up wrapped denial of prohibitions in source',
    input: `/* ${spdx} */\nconst value = 1; /* It is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software. */`,
    expected: 'Exact',
  },
  {
    name: 'SPDX rights follow-up comma-separated denied grant',
    input: `/* ${mit} */\nconst value = 1; /* The claim that you may copy this software, and you may distribute this software is false. */`,
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up wrapped denied grant',
    input:
      spdx +
      '\nThe claim that you may copy this software\nand you may distribute this software is false.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up hyphenated purpose in a denied grant',
    input: `/* ${mit} */\nconst value = 1; /* The claim that you may copy this software for non-commercial use is false. */`,
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up third-party comma continuation',
    input:
      mit +
      '\nThird-party notices:\nYou are not allowed to distribute this software, please contact the author.',
    expected: 'match',
  },
  {
    name: 'SPDX rights follow-up explicit project comma continuation',
    input:
      mit +
      '\nThird-party notices:\nYou are not allowed to distribute this project, please contact the author.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up recipient-qualified restriction',
    input:
      spdx +
      '\nYou are not allowed to distribute this software to third parties.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up comma after a complete restriction',
    input:
      spdx +
      '\nYou are not allowed to distribute this software, please contact the author.',
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up coordinated denial after a full source license',
    input: `/* ${mit} */\nconst value = 1; /* The claim that you may copy this software and you may distribute this software is false. */`,
    expected: 'restricted',
  },
  {
    name: 'SPDX rights follow-up third-party weak object after a full license',
    input:
      mit +
      '\nThird-party notices:\nYou are not allowed to distribute this software.',
    expected: 'match',
  },
  {
    name: 'SPDX rights follow-up explicit project object after a full license',
    input:
      mit +
      '\nThird-party notices:\nYou are not allowed to distribute this project.',
    expected: 'restricted',
  },
  ...[
    'It is not true that you may copy this software.',
    'The claim that this software may be copied is false.',
    'You are not allowed to distribute this software.',
  ].flatMap((text) => [
    {
      name: `SPDX rights follow-up plain denial ${text}`,
      input: spdx + '\n' + text,
      expected: 'restricted' as const,
    },
    {
      name: `SPDX rights follow-up trailing denial ${text}`,
      input: `/* ${spdx} */\nconst value = 1; /* ${text} */`,
      expected: 'restricted' as const,
    },
  ]),
  ...[
    'It is not true that you must not copy this software.',
    'The claim that you are not allowed to distribute this software is false.',
    'If you are not allowed to distribute this software, contact the maintainer.',
    'You are not allowed to modify this software cache.',
  ].map((text) => ({
    name: `SPDX rights follow-up control ${text}`,
    input: spdx + '\n' + text,
    expected: 'Exact' as const,
  })),
  {
    name: 'modal review permission tail preserves a proprietary project state',
    input:
      spdx +
      '\nThird-party notices:\nOur software is proprietary and this software may be used for personal use.',
    expected: 'restricted',
  },
  {
    name: 'modal review active grant does not erase a closed-source project state',
    input:
      spdx +
      '\nThird-party notices:\nOur software is closed source and you may copy this software.',
    expected: 'restricted',
  },
  {
    name: 'modal review weak purpose statement keeps third-party scope',
    input:
      spdx +
      '\nThird-party notices:\nThis software may be used for personal use.\nThis software may only be used for personal use.',
    expected: 'Exact',
  },
  {
    name: 'modal review permission tail keeps a bundled restriction separate',
    input:
      spdx +
      '\nThird-party notices:\nThe bundled software is proprietary and this software may be used for personal use.',
    expected: 'Exact',
  },
  {
    name: 'modal review outer negation does not erase a positive grant',
    input: 'MIT License\nIt is not true that you may copy this software.',
    expected: 'unknown',
  },
  {
    name: 'modal review false not-only claim is not a negated prohibition',
    input:
      'MIT License\nThe claim that this software may be used not only for personal use is false.',
    expected: 'unknown',
  },
  {
    name: 'modal review outer negation still cancels a complete prohibition',
    input: 'MIT License\nIt is not true that you may not copy this software.',
    expected: 'Likely',
  },
  {
    name: 'modal review false exclusive-purpose claim stays nonrestrictive',
    input:
      'MIT License\nThe claim that this software may only be used for personal use is false.',
    expected: 'Likely',
  },
  {
    name: 'modal review historical permission label stays nonrestrictive',
    input:
      'MIT License\nPrevious license: use is permitted only for personal use.',
    expected: 'Likely',
  },
  {
    name: 'modal review history label does not erase a current restriction',
    input:
      'MIT License\nPrevious license: use is permitted only for personal use.\nYou must not redistribute this software.',
    expected: 'unknown',
  },
  {
    name: 'modal review source false purpose claim stays nonrestrictive',
    input:
      '/* MIT License */\nconst value = 1; /* The claim that this software may only be used for personal use is false. */',
    expected: 'Likely',
  },
  {
    name: 'modal review source affirmed purpose claim remains restrictive',
    input:
      '/* MIT License */\nconst value = 1; /* The claim that this software may only be used for personal use is true. */',
    expected: 'unknown',
  },
  {
    name: 'modal review purpose limit survives a purpose-tailed negation',
    input:
      spdx +
      '\nThis software may only be used for personal use and it is not true that you must not copy this software for personal use.',
    expected: 'restricted',
  },
  {
    name: 'modal review purpose-tailed negation remains nonrestrictive',
    input:
      spdx +
      '\nThis software may be used for personal use and it is not true that you must not copy this software for personal use.',
    expected: 'Exact',
  },
  {
    name: 'modal review complete purpose-tailed source comment stays nonrestrictive',
    input:
      '/* MIT License */\nconst value = 1; /* This software may be used for personal use and it is not true that you must not copy this software for personal use. */',
    expected: 'Likely',
  },
  {
    name: 'source review ambient function calls are not license grants',
    input:
      '// SPDX-License-Identifier: Apache-2.0\n' +
      'export declare function licensed_under_MIT(): void;\nlicensed_under_MIT();',
    expected: 'Exact',
    licenseId: 'Apache-2.0',
  },
  {
    name: 'modal review purpose limit survives independent negation',
    input:
      spdx +
      '\nThis software may only be used for personal use and it is not true that you must not copy this software.',
    expected: 'restricted',
  },
  {
    name: 'modal review independent negation does not create a restriction',
    input:
      spdx +
      '\nThis software may be used for personal use and it is not true that you must not copy this software.',
    expected: 'Exact',
  },
  {
    name: 'modal review qualified right-hand group retains shared scope',
    input:
      spdx +
      '\nThis software may be used for personal use and previously you must not copy this software and you must not modify this software.',
    expected: 'Exact',
  },
  {
    name: 'modal review purpose limit survives an independent false claim',
    input:
      spdx +
      '\nThis software may only be used for personal use and the claim that you must not copy this software is false.',
    expected: 'restricted',
  },
  {
    name: 'source review expression does not erase an unbound denial call',
    input:
      '// ' +
      spdx +
      '\n(function noop() {});\nthis_project_is_not_licensed_under_MIT();',
    expected: 'restricted',
  },
  {
    name: 'modal review purpose restriction survives plain and',
    input:
      spdx +
      '\nThis software may only be used for personal use and you may copy this software.',
    expected: 'restricted',
  },
  {
    name: 'modal review mixed finite condition remains hypothetical',
    input:
      spdx +
      '\nIf you redistribute this software and you must not copy this software, contact the maintainer.',
    expected: 'Exact',
  },
  {
    name: 'modal review compatibility-form prohibition comment survives',
    input:
      '/* MIT License */\nconst value = 1; /* You must not cop\uFF59 this software. */',
    expected: 'unknown',
  },
  {
    name: 'source review expression does not erase SQL denial evidence',
    input:
      '// ' +
      spdx +
      '\n(function noop() {});\n--this_project_is_not_licensed_under_MIT;',
    expected: 'restricted',
  },
  {
    name: 'source review declared function call is not a license grant',
    input:
      '// SPDX-License-Identifier: Apache-2.0\n' +
      'function licensed_under_MIT() {}\nlicensed_under_MIT();\nlicensed_under_MIT.call(null);',
    expected: 'Exact',
    licenseId: 'Apache-2.0',
  },
  {
    name: 'modal review incomplete shared-subject group stays bounded',
    input:
      spdx +
      '\nIt is not true that ' +
      Array(64).fill('you must not copy our software').join(' and ') +
      ' extra.',
    expected: 'Exact',
  },
  {
    name: 'modal review first strong assertion ends third-party scope',
    input:
      spdx +
      '\nThird-party notices:\nOur software may only be used for personal use.',
    expected: 'restricted',
  },
  {
    name: 'modal review weak assertion retains third-party scope',
    input:
      spdx +
      '\nThird-party notices:\nThis software may only be used for personal use.',
    expected: 'Exact',
  },
  {
    name: 'modal review library prohibition survives source comment stripping',
    input:
      '/* MIT License */\nconst value = 1; /* This library may not be redistributed. */',
    expected: 'unknown',
  },
  {
    name: 'modal review historical library prohibition remains nonbinding',
    input:
      '/* MIT License */\nconst value = 1; /* Previously: this library may not be redistributed. */',
    expected: 'Likely',
  },
  {
    name: 'modal review completed rights grant before coordinated purpose limit',
    input:
      spdx +
      '\nIf you redistribute this software, you may copy this software, and this software may only be used for personal use.',
    expected: 'restricted',
  },
  {
    name: 'modal review library purpose survives source comment stripping',
    input:
      '/* MIT License */\nconst value = 1; /* This library may only be used for personal use. */',
    expected: 'unknown',
  },
  {
    name: 'modal review hypothetical library purpose remains nonbinding',
    input:
      '/* MIT License */\nconst value = 1; /* If this library may only be used for personal use. */',
    expected: 'Likely',
  },
  {
    name: 'modal review purpose restriction retains a bounded within qualifier',
    input:
      spdx +
      '\nThis software may only be used for personal use within the United States.',
    expected: 'restricted',
  },
  {
    name: 'modal review redistribution comment retains its within qualifier',
    input:
      '/* MIT License */\nconst value = 1; /* You may not redistribute this software within the United States. */',
    expected: 'unknown',
  },
  {
    name: 'modal review completed restrictive main before coordinated grant',
    input:
      spdx +
      '\nIf you redistribute this software, this software may only be used for personal use, and you may copy this software.',
    expected: 'restricted',
  },
  {
    name: 'modal review completed neutral main before coordinated restriction',
    input:
      spdx +
      '\nIf you redistribute this software, this software may be used for personal use, and this software may only be used for personal use.',
    expected: 'restricted',
  },
  {
    name: 'modal review genuinely hypothetical purpose coordination',
    input:
      spdx +
      '\nIf this software may only be used for personal use, and you may copy this software, contact the maintainer.',
    expected: 'Exact',
  },
  {
    name: 'modal review reverse-engineering prohibition comment',
    input:
      '/* MIT License */\nconst value = 1; /* You must not reverse engineer this software. */',
    expected: 'unknown',
  },
  {
    name: 'modal review unknown assertion before an embedded qualifier',
    input:
      '/* MIT License */\nconst value = 1; /* Redistribution stays permitted unless this software may only be used for personal use. */',
    expected: 'unknown',
  },
  {
    name: 'modal review purpose restriction after a completed condition',
    input:
      '/* MIT License */\nconst value = 1; /* If you redistribute this software, this software may only be used for personal use. */',
    expected: 'unknown',
  },
  {
    name: 'modal review double negative preserves a purpose restriction',
    input:
      spdx +
      '\nIt is not false that this software may only be used for personal use.',
    expected: 'restricted',
  },
  {
    name: 'modal review negated history preserves a purpose restriction',
    input:
      spdx +
      '\nCurrently, not previously: this software may only be used for personal use.',
    expected: 'restricted',
  },
  {
    name: 'modal review prohibition before an unpunctuated contrast',
    input:
      '/* MIT License */\nconst value = 1; /* You may not redistribute this software but you may modify it. */',
    expected: 'unknown',
  },
  {
    name: 'modal review historical prohibition comment',
    input:
      '/* MIT License */\nconst value = 1; /* Previously: you must not copy this software. */',
    expected: 'Likely',
  },
  {
    name: 'modal review current prohibition after history',
    input:
      spdx +
      '\nPreviously: you must not copy this software but you must not redistribute this software.',
    expected: 'restricted',
  },
  {
    name: 'modal review negated history preserves a prohibition',
    input:
      spdx + '\nCurrently, not previously: you must not copy this software.',
    expected: 'restricted',
  },
  {
    name: 'modal review late restriction after unknown comma items',
    input:
      spdx +
      '\nCopying is not prohibited' +
      ', x'.repeat(64) +
      ', but use is permitted only for personal use.',
    expected: 'restricted',
  },
  {
    name: 'modal review incomplete clause analysis',
    input:
      spdx +
      '\nIf copying is prohibited' +
      ', and use is permitted for personal use'.repeat(64) +
      '.',
    expected: 'incomplete',
  },
  {
    name: 'modal review project statement ends third-party carry',
    input:
      spdx +
      '\nThird-party notices:\nOur project may be used for personal use.\nUse of this software is permitted only for personal use.',
    expected: 'restricted',
  },
  {
    name: 'modal review coordinated hypothetical prohibition comment',
    input:
      '/* MIT License */\nconst value = 1; /* If you must not copy this software and you must not modify this software, contact the maintainer. */',
    expected: 'Likely',
  },
  {
    name: 'modal review main prohibition after a condition',
    input:
      spdx +
      '\nIf you redistribute this software, this software must not be modified.',
    expected: 'restricted',
  },
  {
    name: 'modal review contracted prohibition comment',
    input:
      '/* MIT License */\nconst value = 1; // This software can\u2019t be redistributed.',
    expected: 'unknown',
  },
  {
    name: 'modal review false prohibition claim',
    input:
      '/* MIT License */\nconst value = 1; /* The claim that this software must not be copied is false. */',
    expected: 'Likely',
  },
  {
    name: 'modal review coordinated outer negation',
    input:
      '/* MIT License */\nconst value = 1; /* It is not true that you must not copy this software and you must not modify this software. */',
    expected: 'Likely',
  },
  {
    name: 'modal review coordinated false prohibition claim',
    input:
      '/* MIT License */\nconst value = 1; /* The claim that this software must not be copied and this software must not be modified is false. */',
    expected: 'Likely',
  },
  {
    name: 'modal review independent restriction after coordinated negation',
    input:
      spdx +
      '\nIt is not true that you must not copy this software and you must not modify this software, but you must not redistribute this software.',
    expected: 'restricted',
  },
  {
    name: 'modal review double negative preserves a prohibition',
    input: spdx + '\nIt is not false that you must not copy this software.',
    expected: 'restricted',
  },
  {
    name: 'modal review license header inside a function expression',
    input:
      '// SPDX-License-Identifier: Apache-2.0\n(function licensed_under_MIT() {});',
    expected: 'Exact',
    licenseId: 'Apache-2.0',
  },
  {
    name: 'modal review license header inside a class expression',
    input:
      '// SPDX-License-Identifier: Apache-2.0\n(class licensed_under_MIT {});',
    expected: 'Exact',
    licenseId: 'Apache-2.0',
  },
  {
    name: 'modal review license header inside an object method',
    input:
      '// SPDX-License-Identifier: Apache-2.0\n({ licensed_under_MIT() {} });',
    expected: 'Exact',
    licenseId: 'Apache-2.0',
  },
  {
    name: 'modal review late restriction beyond repeated permission clauses',
    input:
      spdx +
      '\n' +
      'Use is permitted for personal use, '.repeat(33) +
      'use is permitted only for personal use.',
    expected: 'restricted',
  },
  {
    name: 'modal review repeated nonexclusive clauses',
    input:
      spdx +
      '\n' +
      'Use is permitted for personal use, '.repeat(33) +
      'use is permitted for personal use.',
    expected: 'Exact',
  },
  {
    name: 'modal review late restriction beyond repeated modal clauses',
    input:
      spdx +
      '\n' +
      'This software may be used for personal use, '.repeat(33) +
      'use is permitted only for personal use.',
    expected: 'restricted',
  },
  {
    name: 'modal review negated active prohibition comment',
    input:
      '/* MIT License */\nconst value = 1; /* It is not true that you must not copy this software. */',
    expected: 'Likely',
  },
  {
    name: 'modal review negated passive prohibition comment',
    input:
      '/* MIT License */\nconst value = 1; /* It is not true that this software must not be copied. */',
    expected: 'Likely',
  },
  {
    name: 'modal review hypothetical prohibition comment',
    input:
      '/* MIT License */\nconst value = 1; /* If you must not copy this software, contact the maintainer. */',
    expected: 'Likely',
  },
  {
    name: 'modal review neutral coordinated rights comments',
    input:
      '/* MIT License */\nconst value = 1; /* It is not true that you must not copy this software, but you may copy this software. */',
    expected: 'Likely',
  },
  {
    name: 'modal review trailing passive purposes-only restriction',
    input:
      '/* MIT License */\nconst value = 1; /* This software may be used for personal purposes only. */',
    expected: 'unknown',
  },
  {
    name: 'modal review trailing active purposes-only restriction',
    input:
      '/* MIT License */\nconst value = 1; // You may use this software for personal purposes only.',
    expected: 'unknown',
  },
  {
    name: 'modal review trailing sale prohibition',
    input:
      '/* MIT License */\nconst value = 1; /* You must not sell this software. */',
    expected: 'unknown',
  },
  {
    name: 'modal review exclusive passive purpose',
    input: spdx + '\nThis software may only be used for personal use.',
    expected: 'restricted',
  },
  {
    name: 'modal review exclusive active purpose in source',
    input:
      '// SPDX-License-Identifier: MIT\nconst value = 1; /* You may only use this software for personal use. */',
    expected: 'restricted',
  },
  {
    name: 'modal review wrapped purpose in comments',
    input: spdx + '\n// This software may only\n// be used for personal use.',
    expected: 'restricted',
  },
  {
    name: 'modal review nonexclusive wrapped purpose',
    input: spdx + '\nThis software may be used not\nonly for personal use.',
    expected: 'Exact',
  },
  {
    name: 'modal review trailing prohibition in a block comment',
    input:
      '/* MIT License */\nconst value = 1; /* You may not redistribute this software. */',
    expected: 'unknown',
  },
  {
    name: 'modal review trailing prohibition in a line comment',
    input:
      '/* MIT License */\nconst value = 1; // This software cannot be redistributed.',
    expected: 'unknown',
  },
  {
    name: 'modal review never imperative',
    input: spdx + '\nNever redistribute this software.',
    expected: 'restricted',
  },
  {
    name: 'modal review ordinary software cache instruction',
    input:
      '/* MIT License */\nconst value = 1; // Do not modify this software cache.\nconst next = 2;',
    expected: 'Likely',
  },
  {
    name: 'modal review license header inside a function identifier',
    input:
      '// SPDX-License-Identifier: Apache-2.0\nfunction licensed_under_MIT() {}',
    expected: 'Exact',
    licenseId: 'Apache-2.0',
  },
  {
    name: 'modal review license header inside a class identifier',
    input:
      '// SPDX-License-Identifier: Apache-2.0\nclass released_under_MIT {}',
    expected: 'Exact',
    licenseId: 'Apache-2.0',
  },
  {
    name: 'review follow-up concessive clause after an unknown predicate',
    input:
      '/* MIT License */\nconst a = 1; // Only for (personal use) is this software free albeit rarely updated.\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up assumed condition after an unknown predicate',
    input:
      '/* MIT License */\nconst a = 1; // Only for (personal use) is this software free assuming regularly updated.\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up whilst clause after an unknown predicate',
    input:
      '/* MIT License */\nconst a = 1; // Only for (personal use) is this software free whilst regularly updated.\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up royalty condition after an implementation sentence',
    input:
      '/* MIT License */\nconst a = 1; // Only for (personal use) is this message logged. Commercial use after paying royalties is permitted.\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up temporal clause after an unknown predicate',
    input:
      '/* MIT License */\nconst a = 1; // Only for (personal use) is this software free when updated.\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up infinitive after an implementation predicate',
    input:
      '/* MIT License */\nconst a = 1; // Only for (personal use) is this software updated to charge royalties.\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up explicit restriction after an implementation predicate',
    input:
      '/* MIT License */\nconst a = 1; // Only for (personal use) is this software updated, and you must not sell it.\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up operational adjective before an unknown predicate',
    input:
      '/* MIT License */\nconst a = 1; // Only for (personal use) is this recorded copy free.\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up parenthesized purpose in a logging predicate',
    input:
      '/* MIT License */\nconst a = 1; // Only for (personal use) is this message logged.\nconst b = 2;',
    expected: 'Likely',
  },
  {
    name: 'review follow-up neutral purpose aside in a logging predicate',
    input:
      '/* MIT License */\nconst a = 1; // Only personal use (including evaluation) is logged.\nconst b = 2;',
    expected: 'Likely',
  },
  {
    name: 'review follow-up coordinated neutral purpose aside',
    input:
      '/* MIT License */\nconst a = 1; // Use is permitted, and only personal use (including evaluation) is logged.\nconst b = 2;',
    expected: 'Likely',
  },
  {
    name: 'review follow-up permission predicate after a parenthesized purpose',
    input:
      '/* MIT License */\nconst a = 1; // Only for (personal use) is distribution permitted.\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up modal restriction after a parenthesized purpose',
    input:
      '/* MIT License */\nconst a = 1; // Only for (personal use) may this software be used.\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up restriction inside a purpose aside',
    input:
      '/* MIT License */\nconst a = 1; // Only personal use (Use is prohibited.) is logged.\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up coordinated parenthesized purpose limit',
    input:
      '/* MIT License */\nconst a = 1;\nconst b = 2; // Use is permitted, but for (personal use only).\nconst c = 3;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up coordinated only with a parenthesized purpose',
    input:
      '/* MIT License */\nconst a = 1;\nconst b = 2; // Use is permitted, but only for (personal use).\nconst c = 3;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up coordinated permission restriction',
    input:
      '/* MIT License */\nconst a = 1;\nconst b = 2; // Use is permitted, but for personal use only.\nconst c = 3;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up compound implementation qualifier',
    input:
      '/* MIT License */\nconst a = 1; // Use of read-only buffers is allowed.\nconst b = 2;',
    expected: 'Likely',
  },
  {
    name: 'review follow-up hyphenated permission restriction',
    input:
      '/* MIT License */\nconst a = 1; // Only personal use-cases are permitted.\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up standalone hyphenated use restriction',
    input:
      '/* MIT License */\nconst a = 1; /* Only personal use-cases. */\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up hyphenated implementation terms',
    input:
      '/* MIT License */\nconst a = 1; // Only personal use-case identifiers are logged.\nconst b = 2;',
    expected: 'Likely',
  },
  {
    name: 'review follow-up standalone use limit with a parenthetical note',
    input:
      '/* MIT License */\nconst a = 1; // For personal use only (including evaluation).\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up parenthesized permission restriction',
    input:
      '/* MIT License */\nconst a = 1; // Use is permitted (for personal use only).\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up purpose wording in an implementation predicate',
    input:
      '/* MIT License */\nconst a = 1; // Only personal use is logged.\nconst b = 2;',
    expected: 'Likely',
  },
  {
    name: 'review follow-up permission beside HTTP implementation notes',
    input:
      '/* MIT License */\nconst a = 1; // Commercial use is permitted. Return HTTP 403 Forbidden when clients use expired tokens.\nconst b = 2;',
    expected: 'Likely',
  },
  {
    name: 'review follow-up independent permission and implementation notes',
    input:
      '/* MIT License */ const a = 1; // Commercial use is permitted. Do not edit generated code.',
    expected: 'Likely',
  },
  {
    name: 'review follow-up prohibition after an affirmative permission note',
    input:
      '/* MIT License */ const a = 1; // Use is permitted. Distribution is prohibited.',
    expected: 'unknown',
  },
  {
    name: 'review follow-up incomplete declaration after an ordinary comment',
    input:
      '/* MIT License */\nconst a = 1; /* implementation */ const b = ;\nconst c = 3;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up complete declaration after an ordinary comment',
    input:
      '/* MIT License */\nconst a = 1; /* implementation */ const b = 2;\nconst c = 3;',
    expected: 'Likely',
  },
  {
    name: 'review follow-up benign permission beside closing-line source',
    input: '/* MIT License */ const a = 1; // Commercial use is permitted.',
    expected: 'Likely',
  },
  {
    name: 'review follow-up restriction after a completed branding compound',
    input:
      spdx +
      "\nNo permission is granted for personal use\nof this software's name, and copying is not prohibited\nFor internal use only.",
    expected: 'restricted',
  },
  {
    name: 'review follow-up copyright before a named-header denial',
    input:
      'Licensed under the MIT License.\nCopyright (c) 2024 Example\nNo permission is granted for commercial use.',
    expected: 'unknown',
  },
  {
    name: 'review follow-up wrapped third-party object before contrast',
    input:
      spdx +
      '\nNo permission is granted for commercial use\nof the bundled dependency, but redistribution is prohibited.',
    expected: 'Exact',
  },
  {
    name: 'review follow-up direct library object after a label',
    input:
      'License: MIT\nNo permission is granted for commercial use of this library.',
    expected: 'unknown',
  },
  {
    name: 'review follow-up direct component object after a named header',
    input:
      'Licensed under the MIT License.\nNo permission is granted for commercial use of the component.',
    expected: 'unknown',
  },
  {
    name: 'review follow-up bundled component object after a named header',
    input:
      'Licensed under the MIT License.\nNo permission is granted for commercial use of the bundled component.',
    expected: 'Likely',
  },
  {
    name: 'review follow-up incomplete closing-line declaration',
    input: '/* MIT License */ const a = ;\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up exclusive permission beside a later statement',
    input:
      '/* MIT License */\nconst a = 1;\nconst b = 2; // Use is permitted only for personal use.',
    expected: 'unknown',
  },
  {
    name: 'review follow-up missing declaration initializer',
    input: '/* MIT License */\nconst a = 1;\nconst b = ;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up finite prohibition beside a later statement',
    input:
      '/* MIT License */\nconst a = 1;\nconst b = 2; // Use is prohibited.',
    expected: 'unknown',
  },
  {
    name: 'review follow-up mismatched declaration delimiters',
    input: '/* MIT License */\nconst a = 1;\nconst b = (];\nconst c = 3;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up project name qualification across a line break',
    input:
      spdx +
      '\nNo permission is granted for commercial use of the project\nname.',
    expected: 'Exact',
  },
  {
    name: 'review follow-up explicit project denial after a dependency denial',
    input:
      spdx +
      '\nNo permission is granted for commercial use of the bundled dependency, but no permission is granted for commercial use of this project.',
    expected: 'restricted',
  },
  {
    name: 'review follow-up wrapped qualifier before a coordinated assertion',
    input:
      spdx +
      "\nNo permission is granted for personal use\nof this software's name, and copying is not prohibited.",
    expected: 'Exact',
  },
  {
    name: 'review follow-up owned vendored library qualifier',
    input:
      spdx +
      '\nNo permission is granted for commercial use\nof our vendored library.',
    expected: 'Exact',
  },
  {
    name: 'review follow-up existing unconditional permission denial',
    input:
      'License: MIT\nRegardless of whether you pay a fee, no permission is granted to redistribute this software.',
    expected: 'restricted',
  },
  {
    name: 'review follow-up conditional personal denial after a named header',
    input:
      'Licensed under the MIT License.\nIf no permission is granted for personal use, contact the author.',
    expected: 'Likely',
  },
  {
    name: 'review follow-up branding purpose denial after a complete body',
    input:
      mit +
      "\n\nNo permission is granted for personal use of this software's name.",
    expected: 'Likely',
  },
  {
    name: 'review follow-up denial followed by an independent benign assertion',
    input:
      'SPDX-License-Identifier: MIT\nNo permission is granted for commercial use, and copying is not prohibited.',
    expected: 'restricted',
  },
  {
    name: 'review follow-up permission followed by an independent denial',
    input:
      'SPDX-License-Identifier: MIT\nUse is permitted for personal use, but no permission is granted for commercial use.',
    expected: 'restricted',
  },
  {
    name: 'review follow-up branding qualifier before a separate restriction',
    input:
      "SPDX-License-Identifier: MIT\nNo permission is granted for commercial use\nof this software's name\nFor internal use only.",
    expected: 'restricted',
  },
  {
    name: 'review follow-up denial followed by an explicit project object',
    input:
      'SPDX-License-Identifier: MIT\nNo permission is granted\nfor commercial use of this project.',
    expected: 'restricted',
  },
  {
    name: 'review follow-up purpose denial followed by a software object',
    input:
      'SPDX-License-Identifier: MIT\nNo permission is granted for commercial use\nof this software.',
    expected: 'restricted',
  },
  {
    name: 'review follow-up purpose across multiple incomplete lines',
    input:
      'SPDX-License-Identifier: MIT\nNo permission is granted for\ncommercial\nuse.',
    expected: 'restricted',
  },
  {
    name: 'review follow-up research denial across multiple incomplete lines',
    input:
      'SPDX-License-Identifier: MIT\nPermission is not granted for\nresearch\nuse.',
    expected: 'restricted',
  },
  {
    name: 'review follow-up branding after an incomplete purpose line',
    input:
      "SPDX-License-Identifier: MIT\nNo permission is granted\nfor commercial\nuse of this software's name.",
    expected: 'Exact',
  },
  {
    name: 'review follow-up wrapped purpose denial',
    input:
      'SPDX-License-Identifier: MIT\nNo permission is granted for commercial\nuse.',
    expected: 'restricted',
  },
  {
    name: 'review follow-up wrapped conditional purpose denial',
    input:
      'SPDX-License-Identifier: MIT\nIf\nno permission is granted for commercial use,\ncontact the author.',
    expected: 'Exact',
  },
  {
    name: 'review follow-up wrapped branding qualification',
    input:
      "SPDX-License-Identifier: MIT\nNo permission is granted for commercial use\nof this software's name.",
    expected: 'Exact',
  },
  {
    name: 'review follow-up incomplete source continuation',
    input: '/* MIT License */\nconst a = 1;\nconst b = (\nconst c = 3;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up ordinary comment before closing-line source',
    input: '/* MIT License */ /* implementation */ const a = 1;\nconst b = 2;',
    expected: 'Likely',
  },
  {
    name: 'review follow-up ordinary comment after closing-line header',
    input: '/* MIT License */ /* implementation */\nconst a = 1;\nconst b = 2;',
    expected: 'unknown',
  },
  {
    name: 'review follow-up purpose denial',
    input:
      'SPDX-License-Identifier: MIT\nNo permission is granted for commercial use.',
    expected: 'restricted',
  },
  {
    name: 'review follow-up conditional purpose denial',
    input:
      'SPDX-License-Identifier: MIT\nIf no permission is granted for commercial use, contact the author.',
    expected: 'Exact',
  },
  {
    name: 'review follow-up reflowed canonical MS-PL',
    input: mspl.replace('accept this license.', 'accept this\nlicense.'),
    expected: 'Exact',
    licenseId: 'MS-PL',
  },
  {
    name: 'review follow-up real restriction after reflowed MS-PL',
    input:
      mspl.replace('accept this license.', 'accept this\nlicense.') +
      '\n\nLicense: Proprietary',
    expected: 'restricted',
  },
  {
    name: 'review follow-up multiline declarations after a short header',
    input: '/* MIT License */\nconst a = 1;\nconst b = 2;',
    expected: 'Likely',
  },
  {
    name: 'review follow-up real restriction after multiline declarations',
    input:
      '/* MIT License */\nconst a = 1;\nconst b = 2;\n// Redistribution is prohibited.',
    expected: 'restricted',
  },
  {
    name: 'review follow-up declarations starting on the closing comment line',
    input: '/*\n * MIT License\n */ const a = 1;\nconst b = 2;',
    expected: 'Likely',
  },
  ...[spdx, 'License: MIT', 'Licensed under the MIT License.'].flatMap(
    (header) => [
      {
        name: `${header} with a passive redistribution prohibition`,
        input: header + '\nRedistribution is prohibited.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with an object-qualified exclusive use limit`,
        input:
          header + '\nUse of this software is permitted for personal use only.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a negated passive prohibition`,
        input: header + '\nRedistribution is not prohibited.',
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with a project restriction before a dependency denial`,
        input:
          header +
          '\nUse of our project is permitted for personal use only, but the bundled dependency is not licensed under MIT.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with nonexclusive use before a dependency denial`,
        input:
          header +
          '\nUse of our project is permitted for personal use, but the bundled dependency is not licensed under MIT.',
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with a postposed historical qualification`,
        input: header + '\nRedistribution was prohibited in previous versions.',
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with present-perfect exclusive use`,
        input:
          header +
          '\nUse of this software has been permitted only for personal use.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with present-perfect nonexclusive use`,
        input:
          header +
          '\nUse of this software has been permitted for personal use.',
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with a same-line independent prohibition`,
        input:
          header +
          '\nIf redistribution is prohibited, contact the maintainer. Copying is not allowed.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a passive prohibition before a dependency denial`,
        input:
          header +
          '\nRedistribution is prohibited, but the bundled dependency is not licensed under MIT.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with two independent permission statements`,
        input:
          header +
          '\nUse is permitted for personal use\nUse is permitted only for personal use.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a wrapped comma-and exclusive permission`,
        input:
          header +
          '\nUse is permitted for personal use,\nand use of this software is permitted only for personal use.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a wrapped comma-and outer denial`,
        input:
          header +
          '\nIt is not true that use is permitted for personal use, and\nuse of this software is permitted only for personal use.',
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with a wrapped conditional permission main clause`,
        input:
          header +
          '\nIf use is permitted for personal use,\nUse is permitted only for personal use.',
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with an independent ban after a conditional main clause`,
        input:
          header +
          '\nIf use is permitted for personal use,\nUse is permitted only for personal use.\nCopying is not allowed.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a ban after a complete passive main clause`,
        input:
          header +
          '\nIf use is permitted for personal use, use of this software is prohibited\nCopying is not allowed.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with an independent comma-and exclusive permission`,
        input:
          header +
          '\nUse is permitted for personal use, and use of this software is permitted only for personal use.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a comma-and dependency denial after a passive ban`,
        input:
          header +
          '\nRedistribution is prohibited, and the bundled dependency is not licensed under MIT.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a comma-and passive denial after an exclusive limit`,
        input:
          header +
          '\nUse of this software is permitted only for personal use, and copying is not prohibited.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a later conditional statement after an exclusive limit`,
        input:
          header +
          '\nUse of this software is permitted only for personal use, and if use is permitted for personal use only, contact the maintainer.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with an exclusive limit after two nonexclusive clauses`,
        input:
          header +
          '\nUse is permitted for personal use, and use is permitted for personal use, and use of this software is permitted only for personal use.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a compatibility-comma restriction boundary`,
        input:
          header +
          '\nRedistribution is prohibited\uFF0C the bundled dependency is not licensed under MIT.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a neither-nor prohibition denial`,
        input: header + '\nRedistribution is neither prohibited nor forbidden.',
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with a real ban after a neither-nor denial`,
        input:
          header +
          '\nRedistribution is neither prohibited nor forbidden, but copying is not allowed.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a past-tense brand restriction`,
        input: header + "\nUse of this software's name was prohibited.",
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with a name-copying restriction`,
        input: header + "\nCopying of the project's name is not permitted.",
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with an appositive exclusive-use restriction`,
        input:
          header +
          '\nUse of this application, including its source code, is permitted only for internal use.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with appositive nonexclusive use`,
        input:
          header +
          '\nUse of this application, including its source code, is permitted for internal use.',
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with a bounded exclusive-use location`,
        input:
          header +
          '\nUse of this software is permitted for personal use only within the United States.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with nonexclusive use in a location`,
        input:
          header +
          '\nUse of this software is permitted for personal use within the United States.',
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with a normalized prohibition before a dependency`,
        input:
          header +
          '\nRedistribution is \uFF50\uFF52\uFF4F\uFF48\uFF49\uFF42\uFF49\uFF54\uFF45\uFF44, but the bundled dependency is not licensed under MIT.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a wrapped normalized prohibition`,
        input:
          header +
          '\nRedistribution is\n\uFF50\uFF52\uFF4F\uFF48\uFF49\uFF42\uFF49\uFF54\uFF45\uFF44.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a normalized dependency prohibition`,
        input:
          header +
          '\nFor the bundled dependency, redistribution is \uFF50\uFF52\uFF4F\uFF48\uFF49\uFF42\uFF49\uFF54\uFF45\uFF44.',
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with a three-line conditional prohibition`,
        input:
          header +
          '\nIf\nredistribution\nis prohibited, contact the maintainer.',
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with a real ban after a three-line condition`,
        input:
          header +
          '\nIf\nredistribution\nis prohibited, contact the maintainer.\nCopying is not allowed.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with coordinated branding actions`,
        input:
          header +
          "\nRedistribution and use of this software's name is prohibited.",
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with coordinated mixed software and branding actions`,
        input:
          header +
          "\nRedistribution and use of this software's name and this software is prohibited.",
        expected: 'restricted' as const,
      },
      {
        name: `${header} with an independent ban after a completed condition`,
        input:
          header +
          '\nIf needed, contact the maintainer\nCopying is not allowed.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with a contrasting ban after a completed condition`,
        input:
          header +
          '\nIf needed, contact the maintainer, but copying is not allowed.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with an incomplete condition before a prohibition`,
        input: header + '\nIf needed,\nCopying is not allowed.',
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with wrapped mixed software and branding objects`,
        input:
          header +
          "\nRedistribution of this software and\nuse of this software's name is prohibited.",
        expected: 'restricted' as const,
      },
      {
        name: `${header} with wrapped shared branding objects`,
        input:
          header +
          "\nRedistribution and\nuse of this software's name is prohibited.",
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with wrapped exclusive software use`,
        input:
          header +
          '\nUse of this software is\npermitted only for personal use.',
        expected: 'restricted' as const,
      },
      {
        name: `${header} with wrapped nonexclusive software use`,
        input:
          header + '\nUse of this software is\npermitted for personal use.',
        expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
      },
      {
        name: `${header} with exclusive software use one word per line`,
        input:
          header +
          '\nUse\nof\nthis\nsoftware\nis\npermitted\nonly\nfor\npersonal\nuse.',
        expected: 'restricted' as const,
      },
    ],
  ),
  {
    name: 'full MIT body with a trailing same-license denial',
    input: mit + '\n\nThis project is not licensed under MIT.',
    expected: 'restricted',
  },
  {
    name: 'full MIT body with a leading same-license denial',
    input: 'This project is not licensed under MIT.\n\n' + mit,
    expected: 'restricted',
  },
  {
    name: 'SPDX and full MIT body with a trailing denial',
    input: spdx + '\n' + mit + '\n\nThis project is not licensed under MIT.',
    expected: 'restricted',
  },
  {
    name: 'full MIT body with an other-license denial',
    input: mit + '\n\nThis project is not licensed under Apache-2.0.',
    expected: 'Likely',
  },
  {
    name: 'full MIT body with a third-party denial',
    input: mit + '\n\nThe bundled dependency is not licensed under MIT.',
    expected: 'Likely',
  },
  {
    name: 'asserted template literal',
    input: asserted,
    expected: 'unknown',
  },
  {
    name: 'asserted template with a genuine MIT comment',
    input: comment + asserted,
    expected: 'Exact',
  },
  {
    name: 'passive-prohibition identifier',
    input: comment + 'const redistribution_is_prohibited = false;',
    expected: 'Exact',
  },
  {
    name: 'passive-prohibition identifier with a genuine prohibition',
    input:
      comment +
      'const redistribution_is_prohibited = false;\n// Redistribution is prohibited.',
    expected: 'restricted',
  },
  {
    name: 'quoted license label',
    input: 'License: "MIT"',
    expected: 'Likely',
  },
  ...[
    '(<boolean>this_project_is_not_licensed_under_MIT);',
    'const marker = true;\nthis_project_is_not_licensed_under_MIT();',
  ].flatMap((source) => [
    {
      name: `full MIT comment with source identifier ${source}`,
      input: `/*\n${mit}\n*/\n${source}`,
      expected: 'Exact' as const,
    },
    {
      name: `full MIT comment with source identifier and real denial ${source}`,
      input:
        `/*\n${mit}\n*/\n${source}` +
        '\n// This project is not licensed under MIT.',
      expected: 'restricted' as const,
    },
  ]),
  {
    name: 'GNU only grant with denial of its other text-compatible qualifier',
    input:
      gplGrant + '\n\nThis project is not licensed under GPL-3.0-or-later.',
    expected: 'match',
    licenseId: 'GPL-3.0-only',
  },
  ...[
    ['GPL-3.0-only', 'GPL-3.0-or-later'],
    ['GPL-3.0-or-later', 'GPL-3.0-only'],
  ].map(([licenseId, deniedId]) => ({
    name: `GNU SPDX ${licenseId} with denial of only its other qualifier`,
    input:
      `SPDX-License-Identifier: ${licenseId}\n\n${gpl}\n\n` +
      `This project is not licensed under ${deniedId}.`,
    expected: 'match' as const,
    licenseId,
  })),
  {
    name: 'GNU only grant with denial of its actual qualifier',
    input: gplGrant + '\n\nThis project is not licensed under GPL-3.0-only.',
    expected: 'restricted',
  },
  {
    name: 'GNU independent bare grant after an unrelated denial',
    input:
      gplGrant +
      '\n\nThis project is not licensed under MIT\nGPL-3.0-or-later.',
    expected: 'gnu-project-conflict',
  },
  ...[spdx, 'License: MIT'].map((header) => ({
    name: `${header} with nonexclusive object-qualified use`,
    input: header + '\nUse of this software is permitted for personal use.',
    expected: header === spdx ? ('Exact' as const) : ('Likely' as const),
  })),
]

for (const padded of [false, true]) {
  for (const input of [
    '/* SPDX-License-Identifier: MIT */ /* SPDX-License-Identifier: Apache-2.0 */',
    '/* SPDX-License-Identifier: MIT */\nconst value = 1; // SPDX-License-Identifier: Apache-2.0',
    '/* SPDX-License-Identifier: MIT */ const value = 1 /* note */; /* SPDX-License-Identifier: Apache-2.0 */',
    '/* SPDX-License-Identifier: MIT */ let value = 1; --value; /* SPDX-License-Identifier: Apache-2.0 */',
    'SPDX-License-Identifier: MIT\nlet value = 1;\n--value; /* SPDX-License-Identifier: Apache-2.0 */',
  ]) {
    test(`retains inline SPDX declarations ${input} (${padded ? 'padded' : 'small'})`, async ({
      page,
    }) => {
      await page.goto('./')
      await page
        .getByLabel('License text')
        .fill(input + (padded ? '\n' + ' '.repeat(70 * 1024) : ''))
      const results = page.locator('#results')
      await expect(results).toContainText('compound SPDX expressions')
      await expect(results).toContainText('MIT AND Apache-2.0')
      await expect(results.locator('article')).toHaveCount(0)
      await expect(results.locator('[data-copy]')).toHaveCount(0)
      await expect(results).not.toHaveAttribute('aria-busy')
      await expect(page.getByRole('alert')).toHaveCount(0)
    })
  }
  for (const { name, input, expected, licenseId = 'MIT' } of cases) {
    test(`preserves license context for ${name} (${padded ? 'padded' : 'small'})`, async ({
      page,
    }) => {
      await page.goto('./')
      const results = page.locator('#results')
      await expect(results).toContainText('Paste license text to identify it.')
      await page
        .getByLabel('License text')
        .fill(input + (padded ? '\n' + ' '.repeat(70 * 1024) : ''))
      await expect(results).not.toContainText(
        /Paste license text to identify it\.|Analyzing license text\.\.\./,
      )
      await expect(results).not.toHaveAttribute('aria-busy')
      await expect(page.getByRole('alert')).toHaveCount(0)
      if (licenseId !== 'Apache-2.0')
        await expect(results.locator('[data-copy="Apache-2.0"]')).toHaveCount(0)
      await expect(results).not.toContainText('compound SPDX expressions')
      if (
        expected === 'restricted' ||
        expected === 'unknown' ||
        expected === 'incomplete'
      ) {
        await expect(results).toContainText(
          expected === 'restricted' ? /conflicts|Unknown:/ : 'Unknown:',
        )
        await expect(results.locator('article')).toHaveCount(0)
        await expect(results.locator('[data-copy]')).toHaveCount(0)
        if (expected === 'incomplete') {
          await expect(results).toContainText('complexity limit')
          await expect(results).toContainText('Manual review is required')
          await expect(results).not.toContainText('restrictive license text')
        }
      } else if (expected === 'gnu-project-conflict') {
        await expect(results).toContainText('GNU project declarations conflict')
        await expect(results.locator('article')).toHaveCount(2)
        for (const id of ['GPL-3.0-only', 'GPL-3.0-or-later']) {
          const card = results.locator('article').filter({
            has: page.getByText(id, { exact: true }),
          })
          await expect(
            card.getByText('Possible', { exact: true }),
          ).toBeVisible()
          await expect(
            card.getByText('Manual review', { exact: true }),
          ).toBeVisible()
          await expect(card.getByText('Exact', { exact: true })).toHaveCount(0)
        }
        await expect(
          results.getByText('Possible', { exact: true }),
        ).toHaveCount(2)
      } else {
        const primaryResult = results.locator('article').first()
        await expect(
          primaryResult.locator(`[data-copy="${licenseId}"]`),
        ).toBeEnabled()
        await expect(results).not.toContainText('conflict')
        if (expected !== 'match') {
          await expect(
            primaryResult.getByText(expected, { exact: true }),
          ).toBeVisible()
        }
      }
    })
  }
}
