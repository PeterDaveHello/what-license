import { expect, test } from '@playwright/test'
import { licenses } from '../src/data/licenses.generated'
import {
  boundaryClauses,
  closedClaimBeforeExamples,
  completedClaimSequence,
  longClauses,
  longPrefacedClaim,
  pendingSecondClaim,
  readabilityClaim,
} from '../tests/fixtures/compound-use'

const mit = licenses.find((entry) => entry.licenseId === 'MIT')!.text
const filledGpl = licenses
  .find((entry) => entry.licenseId === 'GPL-3.0-only')!
  .text.replaceAll('<year>', '2026')
  .replaceAll('<name of author>', 'Example Corporation')
const spdx = (text: string) => `SPDX-License-Identifier: MIT\n${text}`
const label = (text: string) => `License: MIT\n${text}`
const source = (text: string) =>
  `/* SPDX-License-Identifier: MIT */\nconst value = 1; /* ${text} */`
const past =
  'Use of this software was restricted to internal use in previous versions'
const negative = 'Use of this software is not restricted to internal use'
const current = 'use of our project is limited to personal use'
const cases = [
  {
    name: 'completed unless instruction before independent label restriction',
    input: label(
      'Third-party notices:\nThis software is licensed only for personal use, but unless you have questions, contact the author, but our software is confidential.',
    ),
    restricted: true,
    manualReview: false,
  },
  {
    name: 'completed assuming instruction before independent commented label restriction',
    input:
      '/* License: MIT\nThird-party notices:\nThis software is licensed only for personal use, but assuming you have questions, contact the author, but our software is confidential.\n*/\nconst value = 1;',
    restricted: true,
    manualReview: false,
  },
  {
    name: 'closed label claim preserves a later unresolved unless condition',
    input: label(
      'Third-party notices:\nThis software is licensed only for personal use, but if needed, read terms, but the claim that it is confidential is false, but unless needed read terms, but our software is proprietary.',
    ),
    restricted: false,
  },
  {
    name: 'completed unless instruction preserves a preceding body grant',
    input: `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\nOur software is licensed under MIT, but unless you have questions, contact the author.\nThis software is restricted to internal use.`,
    restricted: true,
    manualReview: false,
  },
  {
    name: 'only-if instruction keeps the preceding body grant qualified',
    input: `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\nOur software is licensed under MIT, but only if you have questions, contact the author.\nThis software is restricted to internal use.`,
    restricted: false,
  },
  {
    name: 'affirmed historical software label claim preserves inherited scope',
    input: label(
      'Third-party notices:\nThis software is licensed only for personal use, but if needed, read terms, but the claim that our software was confidential in previous versions is true.',
    ),
    restricted: false,
  },
  {
    name: 'closed denied label claim before independent restriction',
    input: label(
      'Third-party notices:\nThis software is licensed only for personal use, but if needed, read terms, but the claim that our software is confidential is false, but our software is proprietary.',
    ),
    restricted: true,
    manualReview: false,
  },
  {
    name: 'closed denied commented label claim before independent restriction',
    input:
      '/* License: MIT\nThird-party notices:\nThis software is licensed only for personal use, but if needed, read terms, but the claim that our software is confidential is false and our software is proprietary.\n*/\nconst value = 1;',
    restricted: true,
    manualReview: false,
  },
  {
    name: 'closed label claim preserves a later unresolved condition',
    input: label(
      'Third-party notices:\nThis software is licensed only for personal use, but if needed, read terms, but the claim that it is confidential is false, but if needed read terms, but our software is proprietary.',
    ),
    restricted: false,
  },
  {
    name: 'historical suffix adverb preserves third-party scope',
    input: spdx(
      'Third-party notices:\nUse of our software has been unrestricted previously.\nThis software is restricted to internal use.',
    ),
    restricted: false,
  },
  {
    name: 'affirmed historical suffix adverb preserves third-party scope',
    input: source(
      'Third-party notices:\nThe claim that use of our software has been unrestricted formerly is true.\nThis software is restricted to internal use.',
    ),
    restricted: false,
  },
  {
    name: 'historical suffix adverb before independent current restriction',
    input: spdx(
      'Third-party notices:\nUse of our software has been unrestricted historically, but use of our project is limited to personal use.',
    ),
    restricted: true,
    manualReview: false,
  },
  {
    name: 'word-limited for-personal-only claim retains manual review',
    input: spdx(
      readabilityClaim(10, 'before use', 'and for personal only', 'true'),
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'oversized documentation-use claim retains manual review',
    input: source(
      readabilityClaim(40, 'after use', 'and for documentation use', 'false'),
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'unrelated documentation-use examples preserve the declaration',
    input: label(
      readabilityClaim(40, 'before use', 'for documentation use cases', 'true'),
    ),
    restricted: false,
  },
  {
    name: 'past use ownership preserves third-party scope',
    input: source(
      'Third-party notices:\nUse of our software was unrestricted.\nThis software is restricted to internal use.',
    ),
    restricted: false,
  },
  {
    name: 'dated use ownership preserves third-party scope',
    input: spdx(
      'Third-party notices:\nUse of our software has been unrestricted in the past.\nThis software is restricted to internal use.',
    ),
    restricted: false,
  },
  {
    name: 'dated grant preserves inherited third-party scope beside a body',
    input: `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\nOur software has been licensed under MIT until recently.\nThis software is restricted to internal use.`,
    restricted: false,
  },
  {
    name: 'unrelated personal-use examples preserve the SPDX declaration',
    input: source(
      readabilityClaim(40, 'before use', 'for personal use cases', 'true'),
    ),
    restricted: false,
  },
  {
    name: 'oversized authorization requirement retains manual review',
    input: spdx(
      readabilityClaim(
        40,
        'before use',
        'and distribution requires authorization',
        'false',
      ),
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'word-limited separate-agreement requirement retains manual review',
    input: source(
      readabilityClaim(
        10,
        'after use',
        'and distribution requires a separate agreement',
        'true',
      ),
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'word-limited no-copying claim retains manual review',
    input: label(readabilityClaim(10, 'before use', 'and no copying', 'false')),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'oversized personal-use-only claim retains manual review',
    input: `${mit}\n\n${readabilityClaim(40, 'before use', 'and personal use only', 'true')}`,
    restricted: true,
    manualReview: true,
  },
  {
    name: 'oversized source-disclosure claim retains manual review',
    input: spdx(
      readabilityClaim(
        40,
        'before use',
        'and modifications must be disclosed',
        'false',
      ),
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'word-limited source-disclosure claim retains manual review',
    input: source(
      readabilityClaim(
        10,
        'after use',
        'and modifications must be disclosed',
        'true',
      ),
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'unrelated oversized nominal-use claim preserves the SPDX declaration',
    input: spdx(readabilityClaim(40, 'before use', '', 'true')),
    restricted: false,
  },
  {
    name: 'oversized mixed use claim still requires manual review',
    input: source(
      longPrefacedClaim(
        'use of the color palette improves readability and our software is confidential',
        'false',
      ),
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'transparent note prefix preserves an independent project restriction',
    input: spdx(
      'Please note that our software is available and use of our project is limited to personal use.',
    ),
    restricted: true,
    manualReview: false,
  },
  {
    name: 'source note prefix preserves an independent project restriction',
    input: source(
      'Third-party notices:\nNote that our software is available and use of our project is limited to personal use.',
    ),
    restricted: true,
    manualReview: false,
  },
  {
    name: 'transparent note prefix does not remove an enclosing condition',
    input: spdx(
      'Third-party notices:\nPlease note that if our software is available and use of our project is limited to personal use, contact the author.',
    ),
    restricted: false,
  },
  {
    name: 'transparent note prefix does not certify an incomplete main clause',
    input: label(
      'Note that our software is available in and use of our project is limited to personal use.',
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'complete main clause cannot dismiss pending use qualification',
    input: spdx(
      `Third-party notices:\n${boundaryClauses.availableBeforeLateCondition}`,
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'second completed instruction exposes an independent label restriction',
    input: label(
      'Third-party notices:\nThis software is licensed only for personal use, but if needed, read terms, but our software is not confidential and if needed, read terms, but our software is proprietary.',
    ),
    restricted: true,
    manualReview: false,
  },
  {
    name: 'second incomplete instruction retains the label condition',
    input: label(
      'Third-party notices:\nThis software is licensed only for personal use, but if needed, read terms, but our software is not confidential and if needed read terms, but our software is proprietary.',
    ),
    restricted: false,
  },
  {
    name: 'unexamined use qualification requires manual review',
    input: spdx(boundaryClauses.lateUseCondition),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'unexamined use ownership requires manual review',
    input: source(boundaryClauses.unexaminedUseOwnership),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'proved restriction survives a long independent use statement',
    input: spdx(boundaryClauses.longIndependentUse),
    restricted: true,
    manualReview: false,
  },
  {
    name: 'affirmed nonrestrictive use preserves project ownership',
    input: spdx(
      'Third-party notices:\nUse is not restricted to internal use.\nThe claim that use of our software is not restricted to internal use is true.\nThis software is restricted to internal use.',
    ),
    restricted: true,
    manualReview: false,
  },
  {
    name: 'denied nonrestrictive use claim does not establish ownership',
    input: source(
      'Third-party notices:\nUse is not restricted to internal use.\nThe claim that use of our software is not restricted to internal use is false.\nThis software is restricted to internal use.',
    ),
    restricted: false,
  },
  {
    name: 'affirmed ownership does not promote earlier weak claim content',
    input: spdx(
      `Third-party notices:\nUse is not restricted to internal use.\n${longClauses.affirmedMixedOwnership}`,
    ),
    restricted: false,
  },
  {
    name: 'affirmed ownership applies after the completed mixed claim',
    input: spdx(
      `Third-party notices:\nUse is not restricted to internal use.\n${longClauses.affirmedMixedOwnership}\nThis software is restricted to internal use.`,
    ),
    restricted: true,
    manualReview: false,
  },
  {
    name: 'historical prefix preserves the third-party section',
    input: source(
      'Third-party notices:\nUse is not restricted to internal use.\nIn previous versions use of our software was restricted to internal use.\nThis software is restricted to internal use.',
    ),
    restricted: false,
  },
  {
    name: 'later and restriction after a completed label condition',
    input: label(
      'Third-party notices:\nThis software is licensed only for personal use, but if you have questions, contact the author, but our software is not confidential and our software is proprietary.',
    ),
    restricted: true,
    manualReview: false,
  },
  {
    name: 'dangling label conditional main requires review',
    input: label(
      'Third-party notices:\nThis software is licensed only for personal use, but if you have questions, the terms are available in, but our software is confidential.',
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'dangling nominal conditional main requires review',
    input: source(
      'If use is limited to internal use, our software is licensed for, but use of our project is limited to personal use, contact the author.',
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'compatibility contrasts retain raw label instruction boundaries',
    input: label(
      'Third-party notices:\nThis software is licensed only for personal use， ＢＵＴ if you have questions， contact the author， ＢＵＴ our software is confidential.',
    ),
    restricted: true,
  },
  {
    name: 'explicit historical use retains the third-party section',
    input: spdx(
      'Third-party notices:\nUse is not restricted to internal use.\nUse of our software was restricted to internal use in previous versions.\nThis software is restricted to internal use.',
    ),
    restricted: false,
  },
  {
    name: 'explicit project use after historical scope remains restrictive',
    input: source(
      'Third-party notices:\nUse is not restricted to internal use.\nUse of our software was restricted to internal use in previous versions.\nUse of our project is limited to personal use.',
    ),
    restricted: true,
  },
  {
    name: 'current nonrestrictive use can establish project ownership',
    input: spdx(
      'Third-party notices:\nUse is not restricted to internal use.\nUse of our software is not restricted to internal use.\nThis software is restricted to internal use.',
    ),
    restricted: true,
  },
  {
    name: 'completed label instruction before an independent restriction',
    input: label(
      'Third-party notices:\nThis software is licensed only for personal use, but if you have questions, contact the author, but our software is confidential.',
    ),
    restricted: true,
  },
  {
    name: 'label instruction without its raw comma stays qualified',
    input: label(
      'Third-party notices:\nThis software is licensed only for personal use, but if you have questions contact the author, but our software is confidential.',
    ),
    restricted: false,
  },
  {
    name: 'raw label instruction boundaries survive source comments',
    input:
      '/* License: MIT\nThird-party notices:\nThis software is licensed only for personal use, but if you have questions, contact the author, but our software is confidential.\n*/\nconst value = 1;',
    restricted: true,
  },
  {
    name: 'unexamined label instruction requires review',
    input: label(
      `Third-party notices:\n${boundaryClauses.longLabelInstruction}`,
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'coordinated relative predicates do not complete the conditional main',
    input: spdx(
      'If use is limited to internal use, the terms which are clear and are binding, but use of our project is limited to personal use, contact the author.',
    ),
    restricted: false,
  },
  {
    name: 'relative predicate alternatives remain inside the condition',
    input: source(
      'If use is limited to internal use, the terms which are clear or are binding, but use of our project is limited to personal use, contact the author.',
    ),
    restricted: false,
  },
  {
    name: 'independent main predicate after coordinated relative states',
    input: label(
      'If use is limited to internal use, the terms which are clear and are binding are applicable, but use of our project is limited to personal use.',
    ),
    restricted: true,
  },
  {
    name: 'oversized coordinated relative clause requires review',
    input: source(
      `If use is limited to internal use, ${boundaryClauses.longRelativeSubject}, but use of our project is limited to personal use.`,
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'active prohibition survives a later nonrestrictive nominal use',
    input: `${mit}\n\nThird-party notices:\n${longClauses.deniedUseThenProhibitionAndUnrestrictedUse}`,
    restricted: true,
  },
  {
    name: 'positive rights before nonrestrictive nominal use stay nonrestrictive',
    input: spdx(
      `Third-party notices:\n${longClauses.deniedUseThenPermissionAndUnrestrictedUse}`,
    ),
    restricted: false,
  },
  {
    name: 'outer claim retains mixed rights and nominal use',
    input: source(
      `Third-party notices:\n${longClauses.deniedMixedProhibition}`,
    ),
    restricted: false,
  },
  {
    name: 'complete negative project state before current nominal use',
    input: label(
      `Third-party notices:\n${longClauses.negativeStateThenPersonalUse}`,
    ),
    restricted: true,
  },
  {
    name: 'condition encloses a project state and nominal use',
    input: spdx(
      `Third-party notices:\n${longClauses.conditionalNegativeState}`,
    ),
    restricted: false,
  },
  {
    name: 'incomplete state before nominal use requires review',
    input: source(
      'Third-party notices:\nUse is not restricted to internal use.\nOur software is licensed for and use of our project is limited to personal use.',
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'explicit grant before an independent conditional instruction',
    input: `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\nOur software is licensed under MIT, but if you have questions, contact the author.\nThis software is restricted to internal use.`,
    restricted: true,
  },
  {
    name: 'history inside an independent instruction does not qualify a grant',
    input: `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\nOur software is licensed under MIT, but if the feature was previously enabled, contact the author.\nThis software is restricted to internal use.`,
    restricted: true,
  },
  {
    name: 'direct grant postcondition retains third-party scope',
    input: `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\nOur software is licensed under MIT, but only if the feature is enabled.\nThis software is restricted to internal use.`,
    restricted: false,
  },
  {
    name: 'active project prohibition after a closed denied use claim',
    input: spdx(
      'Third-party notices:\nThe claim that use of this software is limited to personal use is false and you may not copy our software.',
    ),
    restricted: true,
  },
  {
    name: 'outer denial retains the enclosed active prohibition',
    input: source(
      'Third-party notices:\nThe claim that use of this software is limited to personal use and you may not copy our software is false.',
    ),
    restricted: false,
  },
  {
    name: 'independent project use after a complete dependency statement',
    input: label(
      'Third-party notices:\nOur software is distributed with a dependency and use of our project is limited to personal use.',
    ),
    restricted: true,
  },
  {
    name: 'condition encloses a dependency statement and project use',
    input: source(
      'Third-party notices:\nIf our software is distributed with a dependency and use of our project is limited to personal use, contact the author.',
    ),
    restricted: false,
  },
  {
    name: 'unexamined dependency statement before project use requires review',
    input: spdx(
      `Third-party notices:\n${boundaryClauses.longDependencyPrefix} and use of our project is limited to personal use.`,
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'explicit project grant ends inherited weak-use scope',
    input: `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\nOur software is licensed under MIT.\nThis software is restricted to internal use.`,
    restricted: true,
  },
  {
    name: 'weak license grant retains third-party scope',
    input: `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\nThis software is licensed under MIT.\nThis software is restricted to internal use.`,
    restricted: false,
  },
  {
    name: 'postposed use condition stays qualified before ordinary prose',
    input: label(boundaryClauses.postconditionBeforeLongProse),
    restricted: false,
  },
  {
    name: 'uncertain contrast after a postcondition requires review',
    input: source(
      `Third-party notices:\n${longClauses.conditionalUseThenContrast}`,
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'unexamined project grant boundary requires review',
    input: `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\n${boundaryClauses.longMitGrant}\nThis software is restricted to internal use.`,
    restricted: true,
    manualReview: true,
  },
  {
    name: 'overlong postcondition cannot borrow a project grant',
    input: spdx(boundaryClauses.wrappedConditionBeforeGrant),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'pending second claim exceeds the word window',
    input: spdx(pendingSecondClaim(5)),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'complete claim sequence stays separate from ordinary prose',
    input: source(completedClaimSequence('false')),
    restricted: false,
  },
  {
    name: 'past predicate after a transparent third-party notice',
    input: spdx(
      'Third-party notices:\nSee the license text.\nOur software was confidential.',
    ),
    restricted: false,
  },
  {
    name: 'named dependency does not select the project license',
    input: label(
      'Third-party notices:\nOur software includes a Commons Clause dependency.',
    ),
    restricted: false,
  },
  {
    name: 'license reference identifier retains its hyphenated suffix',
    input: spdx(
      'Third-party notices:\nOur software uses LicenseRef-Proprietary-component.',
    ),
    restricted: true,
    manualReview: false,
  },
  {
    name: 'unresolved license reference identity in a claim requires review',
    input: spdx(
      'Third-party notices:\nThe claim that use of the external component is unrestricted and our software uses LicenseRef-Proprietary-component is true.',
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'pending claim after a closed claim still requires review',
    input: source(pendingSecondClaim(100)),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'closed denied claim before long ordinary text',
    input: spdx(closedClaimBeforeExamples('false', 25)),
    restricted: false,
  },
  {
    name: 'closed affirmed claim before long ordinary text',
    input: source(closedClaimBeforeExamples('true', 25)),
    restricted: true,
    manualReview: false,
  },
  {
    name: 'unexamined coordinated tail after a denied claim requires review',
    input: spdx(boundaryClauses.deniedClaimThenLongUse),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'current license supersedes a prior unlicensed state',
    input: spdx(
      'This project has been unlicensed, but this project is now licensed under MIT.',
    ),
    restricted: false,
  },
  {
    name: 'explicit project state continuation after a full body',
    input: `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\nOur software is restricted to internal use.`,
    restricted: true,
  },
  {
    name: 'weak state continuation retains third-party ownership',
    input: `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\nThis software is restricted to internal use.`,
    restricted: false,
  },
  {
    name: 'denied owned claim does not clear third-party scope',
    input: spdx(
      'Third-party notices:\nThe claim that use of our software is not restricted to internal use and our software is confidential is false.',
    ),
    restricted: false,
  },
  {
    name: 'unexamined explicit state continuation requires review',
    input: `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\n${boundaryClauses.lateStateCondition}`,
    restricted: true,
    manualReview: true,
  },
  {
    name: 'wrapped nominal use beyond the character window requires review',
    input: source(boundaryClauses.wrappedUseAfterDocumentation),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'independent restriction after unrestricted use',
    input: spdx(
      'Use of our project is unrestricted and use of our project is limited to personal use.',
    ),
    restricted: true,
  },
  {
    name: 'unrestricted weak use retains third-party ownership',
    input: source(
      'Third-party notices:\nUse of this software is unrestricted, but use of this software is limited to personal use.',
    ),
    restricted: false,
  },
  {
    name: 'legacy project assertion before a later use condition',
    input: spdx(
      'Third-party notices:\nUse is not restricted to internal use.\nOur project is confidential, but if use is limited to internal use, contact the author.',
    ),
    restricted: true,
  },
  {
    name: 'software assertion before a condition naming the project',
    input: source(
      'Third-party notices:\nUse is not restricted to internal use.\nOur software is confidential, but if use of our project is limited to internal use, contact the author.',
    ),
    restricted: true,
  },
  {
    name: 'introductory project assertion after weak use',
    input: spdx(
      'Third-party notices:\nUse is not restricted to internal use.\nPlease note that our software is confidential.',
    ),
    restricted: true,
  },
  {
    name: 'active owned prohibition after a full body and weak use',
    input: `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\nDo not use our software.`,
    restricted: true,
  },
  {
    name: 'unexamined independent project predicate requires manual review',
    input: source(
      `Third-party notices:\nUse is not restricted to internal use.\n${boundaryClauses.confidentialAfterRepeatedDenials}`,
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'overlong completed condition main requires manual review',
    input: label(boundaryClauses.longConditionMain),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'wrapped overlong condition main requires manual review',
    input: label(boundaryClauses.wrappedLongConditionMain),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'bare dependency prohibition is not project-owned',
    input: label(
      'Third-party notices:\nOur software includes a dependency that may not be used for commercial use.',
    ),
    restricted: false,
  },
  {
    name: 'direct project prohibition with a dependency in its tail',
    input: spdx(
      'Third-party notices:\nUse is not restricted to internal use.\nOur software may not be used for commercial use with a dependency.',
    ),
    restricted: true,
  },
  {
    name: 'wrapped late use subject requires manual review',
    input: source(
      `Third-party notices:\n${boundaryClauses.wrappedUseAfterRepeatedDenials}`,
    ),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'direct project header retains its restrictive license',
    input: source(
      'Third-party notices:\nUse is not restricted to internal use.\nOur software is subject to the Commons Clause.',
    ),
    restricted: true,
  },
  {
    name: 'later independent state after a dependency statement',
    input: spdx(
      'Third-party notices:\nUse is not restricted to internal use.\nOur software includes a dependency and our software is confidential.',
    ),
    restricted: true,
  },
  {
    name: 'embedded component prohibition is not a project prohibition',
    input: label(
      'Third-party notices:\nOur software includes an external component that may not be used for commercial use.',
    ),
    restricted: false,
  },
  {
    name: 'completed notice instruction before an independent restriction',
    input: source(longClauses.copyrightNoticeThenRestriction),
    restricted: true,
  },
  {
    name: 'wrapped affirmed state after unrestricted use',
    input: spdx(longClauses.wrappedAffirmedState),
    restricted: true,
  },
  {
    name: 'overlong use claim requires manual review',
    input: spdx(longClauses.longPersonalUseClaim),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'affirmed restriction after an unrestricted use subject',
    input: spdx(
      'The claim that use of the external component is unrestricted and use of our project is limited to personal use is true.',
    ),
    restricted: true,
  },
  {
    name: 'completed compliance instruction before restriction',
    input: label(
      'If use is limited to internal use, you must comply with the terms, but use of our project is limited to personal use.',
    ),
    restricted: true,
  },
  {
    name: 'relative noun fragment does not complete a main clause',
    input: source(longClauses.incompleteRelativeSubject),
    restricted: false,
  },
  {
    name: 'completed main clause with a relative subject',
    input: spdx(longClauses.completeRelativeSubject),
    restricted: true,
  },
  {
    name: 'wrapped coordinated condition qualifies a claim',
    input: label(longClauses.wrappedCoordinatedCondition),
    restricted: false,
  },
  {
    name: 'later conditional use cannot cancel an earlier assertion',
    input: source(longClauses.stateThenConditionalUse),
    restricted: true,
  },
  {
    name: 'unexamined weak-purpose suffix requires review',
    input: label(`Third-party notices:\n${longClauses.longWeakPurpose}`),
    restricted: true,
    manualReview: true,
  },
  {
    name: 'licensed purpose after completed conditional main',
    input: source(longClauses.completedConditionThenLicensedPurpose),
    restricted: true,
  },
  {
    name: 'modal adverb does not complete a main clause',
    input: spdx(longClauses.incompleteModalMain),
    restricted: false,
  },
  {
    name: 'never-false conclusion affirms a restriction',
    input: spdx(
      'The claim that use of our project is limited to personal use is never false.',
    ),
    restricted: true,
  },
  {
    name: 'weak licensed purpose before independent label restriction',
    input: label(
      'Third-party notices:\nThis software is licensed only for personal use, but our software is confidential.',
    ),
    restricted: true,
  },
  {
    name: 'conditional purpose retains third-party scope',
    input: source(longClauses.conditionalLicensedPurpose),
    restricted: false,
  },
  {
    name: 'geographic comma fragment is not a main clause',
    input: spdx(longClauses.geographicComma),
    restricted: false,
  },
  {
    name: 'complete declarative main before restriction',
    input: label(
      'If use is limited to internal use, you should contact the author, but use of our project is limited to personal use.',
    ),
    restricted: true,
  },
  {
    name: 'affirmed project use after third-party state',
    input: spdx(longClauses.affirmedThirdPartyStateThenUse),
    restricted: true,
  },
  {
    name: 'false mixed third-party claim',
    input: source(longClauses.deniedThirdPartyStateThenUse),
    restricted: false,
  },
  {
    name: 'affirmed project state before use clause',
    input: source(longClauses.affirmedStateThenNegativeUse),
    restricted: true,
  },
  {
    name: 'affirmed mixed project restriction',
    input: spdx(longClauses.affirmedUseThenState),
    restricted: true,
  },
  {
    name: 'coordinated conditions without completed main clause',
    input: source(longClauses.coordinatedConditions),
    restricted: false,
  },
  {
    name: 'completed main clause after internal contrast',
    input: label(longClauses.contrastInsideCondition),
    restricted: true,
  },
  {
    name: 'completed use condition before independent restriction',
    input: spdx(
      `If use of this software is restricted to internal use, contact the author, but ${current}.`,
    ),
    restricted: true,
  },
  {
    name: 'unrelated preface before independent restriction',
    input: spdx(`Read the terms carefully, but ${current}.`),
    restricted: true,
  },
  {
    name: 'wrapped preface before independent restriction',
    input: label(`Read the terms carefully,\nbut ${current}.`),
    restricted: true,
  },
  {
    name: 'past-perfect negation before current use',
    input: source(
      `Use of this software had not been restricted to internal use, but ${current}.`,
    ),
    restricted: true,
  },
  {
    name: 'split assuming condition',
    input: source(
      'The claim that use of our project is limited to personal use is true\nonly\nassuming use of this software is restricted to internal use.',
    ),
    restricted: false,
  },
  {
    name: 'present-perfect negation',
    input: spdx('Use of our project has not been restricted to internal use.'),
    restricted: false,
  },
  {
    name: 'ordinary use before project state',
    input: spdx(
      'Third-party notices:\nUse is not restricted to internal use and our software is confidential.',
    ),
    restricted: true,
  },
  {
    name: 'full body before weak use and project state',
    input: `${mit}\nThird-party notices:\nUse is not restricted to internal use and our software is confidential.`,
    restricted: true,
  },
  {
    name: 'closed claim before modal prohibition',
    input: source(longClauses.deniedUseThenModalProhibition),
    restricted: true,
  },
  {
    name: 'complete third-party object before project use',
    input: label(
      'Use of the software dependency is limited to internal use, but use of our project is limited to personal use.',
    ),
    restricted: true,
  },
  {
    name: 'split conditional modifier',
    input: spdx(longClauses.splitOnlyIf),
    restricted: false,
  },
  {
    name: 'separate modified condition after project state',
    input: source(longClauses.stateThenSeparateOnlyIf),
    restricted: true,
  },
  {
    name: 'history before current',
    input: spdx(`${past}, but ${current}.`),
    restricted: true,
  },
  {
    name: 'comma and',
    input: label(`${past}, and ${current}.`),
    restricted: true,
  },
  {
    name: 'bare and source',
    input: source(`${past} and ${current}.`),
    restricted: true,
  },
  {
    name: 'unqualified use',
    input: spdx(
      'Use is not restricted to internal use and use is limited to personal use.',
    ),
    restricted: true,
  },
  {
    name: 'negative present perfect',
    input: label(longClauses.negativePresentPerfect),
    restricted: true,
  },
  {
    name: 'complete body',
    input: `${mit}\n${past}, but ${current}.`,
    restricted: true,
  },
  {
    name: 'wrapped conjunction',
    input: spdx(`${past}\nand ${current}.`),
    restricted: true,
  },
  {
    name: 'whole condition',
    input: spdx(
      `If use of this software is restricted to internal use and ${current}, contact the author.`,
    ),
    restricted: false,
  },
  {
    name: 'whole false claim',
    input: source(
      `The claim that use of this software is restricted to internal use but ${current} is false.`,
    ),
    restricted: false,
  },
  {
    name: 'wrapped condition',
    input: spdx(
      `If\nuse of this software is restricted to internal use and ${current}, contact the author.`,
    ),
    restricted: false,
  },
  {
    name: 'weak third-party subject',
    input: label(
      `Third-party notices:\n${negative}, but use of this software is limited to personal use.`,
    ),
    restricted: false,
  },
  { name: 'historical statement', input: label(`${past}.`), restricted: false },
  {
    name: 'two negative clauses',
    input: spdx(
      `${negative} and usage of our project is not limited to personal use.`,
    ),
    restricted: false,
  },
  {
    name: 'explicit project after third party',
    input: spdx(`Third-party notices:\n${negative}, but ${current}.`),
    restricted: true,
  },
  {
    name: 'licensed declaration after weak use',
    input: spdx(
      'Third-party notices:\nUse is not restricted to internal use.\nOur software is licensed only for personal use.',
    ),
    restricted: true,
  },
  {
    name: 'completed false claim',
    input: label(
      `The claim that use of this software is restricted to internal use is false, but ${current}.`,
    ),
    restricted: true,
  },
  {
    name: 'affirmed claim',
    input: spdx(longClauses.affirmedUseThenNegativeUse),
    restricted: true,
  },
  {
    name: 'confidential state after weak use',
    input: spdx(
      'Third-party notices:\nUse is not restricted to internal use.\nOur software is confidential.',
    ),
    restricted: true,
  },
  {
    name: 'affirmed compound claim',
    input: source(longClauses.affirmedCompoundUse),
    restricted: true,
  },
  {
    name: 'wrapped claim conclusion',
    input: label(
      'The claim that use of our project is limited to personal use\nis\ntrue.',
    ),
    restricted: true,
  },
  {
    name: 'postposed conditional conclusion',
    input: spdx(
      'The claim that use of our project is limited to personal use is false if this statement is true.',
    ),
    restricted: false,
  },
  {
    name: 'postposed comma condition',
    input: source(longClauses.commaIf),
    restricted: false,
  },
  {
    name: 'postposed wrapped condition',
    input: label(longClauses.wrappedIf),
    restricted: false,
  },
  {
    name: 'source string',
    input: `/* SPDX-License-Identifier: MIT */\nconst note = "${negative}, but ${current}.";`,
    restricted: false,
  },
  {
    name: 'third-party clause before project restriction',
    input: spdx(
      'Use of the external component is limited to internal use, but use of our project is limited to personal use.',
    ),
    restricted: true,
  },
  {
    name: 'closed claim before project state',
    input: source(longClauses.deniedUseThenConfidentialState),
    restricted: true,
  },
  {
    name: 'project state before separate condition',
    input: spdx(longClauses.stateThenSeparateCondition),
    restricted: true,
  },
  {
    name: 'nested claim',
    input: label(longClauses.nestedDeniedClaim),
    restricted: false,
  },
  {
    name: 'postposed only-if comma condition',
    input: spdx(longClauses.commaOnlyIf),
    restricted: false,
  },
  {
    name: 'postposed only-if wrapped condition',
    input: source(longClauses.wrappedOnlyIf),
    restricted: false,
  },
]

for (const padded of [false, true]) {
  for (const [name, body] of [
    ['line-commented', filledGpl.replace(/^/gm, '// ')],
    ['block-commented', `/*\n${filledGpl.replace(/^/gm, ' * ')}\n */`],
  ]) {
    test(`keeps filled GNU prose outside use-condition limits (${name}, ${padded ? 'padded' : 'small'})`, async ({
      page,
    }) => {
      await page.goto('./')
      await page
        .getByLabel('License text')
        .fill(
          `License: GPL-3.0-only\n\n${body}` +
            (padded ? '\n' + ' '.repeat(70 * 1024) : ''),
        )
      const results = page.locator('#results')
      await expect(
        results
          .locator('article')
          .first()
          .locator('[data-copy="GPL-3.0-only"]'),
      ).toBeVisible()
      await expect(results).not.toHaveAttribute('aria-busy')
      await expect(page.getByRole('alert')).toHaveCount(0)
    })
  }
  for (const { name, input, restricted, manualReview } of cases) {
    test(`keeps compound use scope: ${name} (${padded ? 'padded' : 'small'})`, async ({
      page,
    }) => {
      await page.goto('./')
      await page
        .getByLabel('License text')
        .fill(input + (padded ? '\n' + ' '.repeat(70 * 1024) : ''))
      const results = page.locator('#results')
      if (restricted) {
        await expect(results).toContainText(/Unknown:|conflicts/)
        await expect(results.locator('article')).toHaveCount(0)
        if (manualReview)
          await expect(results).toContainText('Manual review is required')
        if (manualReview === false)
          await expect(results).not.toContainText('Manual review is required')
      } else {
        await expect(
          results.locator('article').first().locator('[data-copy="MIT"]'),
        ).toBeVisible()
      }
      await expect(results).not.toHaveAttribute('aria-busy')
      await expect(page.getByRole('alert')).toHaveCount(0)
    })
  }
}
