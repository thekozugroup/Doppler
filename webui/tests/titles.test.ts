import { test } from 'node:test'
import assert from 'node:assert/strict'
import { eraIssues, kindsOf } from '../lib/bridge/era.ts'
import {
  artistSet,
  chooseMatch,
  isVersionNote,
  sameArtist,
  sameTrack,
  titleKey,
} from '../lib/bridge/matching.ts'
import { DEFAULT_RULES, type RuleId } from '../lib/bridge/rules.ts'
import type { Track } from '../lib/bridge/types.ts'

const titled = (title: string, album: string, extra: Partial<Track> = {}): Track => ({
  id: title,
  title,
  artist: 'Artist',
  album,
  ...extra,
})

// Real titles and albums, and the kinds of recording a name-based check
// should see in each. Most rows are names that only look like a version note.
const TITLES: Array<[title: string, album: string, kinds: RuleId[]]> = [
  ['Live and Let Die', 'Live and Let Die (Soundtrack)', []],
  ['Live and Let Die', 'Band on the Run', []],
  ['Live in the Moment', 'Woodstock', []],
  ['Live Forever', 'Definitely Maybe', []],
  ['Live Forever', 'Live Forever - Single', []],
  ['Live Like You Were Dying', 'Live Like You Were Dying', []],
  ["Live While We're Young", 'Take Me Home', []],
  ["Live While We're Young", "Live While We're Young - Single", []],
  ['Violet', 'Live Through This', []],
  ['Live From the Gutter', 'What a Time to Be Alive', []],
  ['Live On', 'X', []],
  ['Wait for Sleep', 'Learn to Live', []],
  ['Ascension', 'Long Live', []],
  ['Song', 'The Way We Live', []],
  ['Stay (I Want to Live)', 'X', []],
  ['Forever Young (I Wanna Live!)', 'X', []],
  ['Song', 'One Night Live', ['live']],
  ['Song', 'Live', ['live']],
  ['Song', 'Volume I Live', ['live']],
  ['Honky Tonk Women', 'Love You Live', ['live']],
  ['Song', 'All Night Long Live', ['live']],
  ['Song', 'Thank You Live', ['live']],
  ['Song (Love You Live)', 'X', ['live']],
  ['Song', 'Where You Live', []],
  ['Song', 'How I Live', []],
  ['Song', 'While They Live', []],
  ['Song', 'When We Live', []],
  ['Song', 'As You Live', []],
  ['Song', 'If I Live', []],
  ['Song', 'Why We Live', []],
  ['Song', 'Because You Live', []],
  ['Song', 'Gonna Live', []],
  ['Song', 'Gotta Live', []],
  ['Stand', 'Long Live!', []],
  ['Song', 'Learn to Live (Live)', ['live']],
  ['Song', 'Long Live Live', ['live']],
  ['Song (Long Live at Wembley)', 'X', ['live']],
  ['Live Your Life (feat. Rihanna)', 'Paper Trail', []],
  ['Hits Different', 'Midnights (The Til Dawn Edition)', []],
  ['Hits Different', 'Hits Different - Single', []],
  ['Cover Me', 'Born in the U.S.A.', []],
  ['Under Cover of Darkness', 'Under Cover of Darkness - Single', []],
  ['Cover Me Up', 'Southeastern', []],
  ['Ignition (Remix)', 'Chocolate Factory', ['remix']],
  ['Bark at the Moon', 'The Ultimate Sin', []],
  ['Shot in the Dark', 'The Ultimate Sin', []],
  ['Best of You', 'In Your Honor', []],
  ['Best of You', 'Best of You - Single', []],
  ['The New Workout Plan', 'The College Dropout', []],
  ['All Time Low', 'All Time Low - Single', []],
  ['Hero', "#1's", ['compilation']],
  ['Superstition', "Number 1's", ['compilation']],
  ['Billie Jean', 'Number Ones', ['compilation']],
  ['Mask Off', 'Mixtape Pluto', []],
  ['Song (Original Stereo Mix)', 'A', []],
  ['Song (2009 Stereo Mix)', 'A', []],
  ['Song (Radio Mix)', 'A', []],
  ['Song (Extended Mix)', 'A', ['remix']],
  ["(I Can't Get No) Satisfaction", 'Out of Our Heads', []],
  ["Don't You (Forget About Me)", 'The Breakfast Club', []],
  ['Thunder Road (Live at the Hammersmith Odeon)', 'X', ['live']],
  ['Hotel California - Live On MTV, 1994', 'Hell Freezes Over', ['live']],
  ["Love Story (Taylor's Version)", "Fearless (Taylor's Version)", ['rerecording']],
  ['Bohemian Rhapsody - Remastered 2011', 'A Night at the Opera', []],
  ['Layla (Acoustic)', 'Unplugged', ['arrangement', 'live']],
  ['About a Girl', 'MTV Unplugged in New York', ['live']],
  ['Jam Session', 'X', []],
  ['Peaches (feat. Daniel Caesar & Giveon)', 'Justice', []],
  ['Stan (feat. Dido)', 'Curtain Call: The Hits', ['compilation']],
  ['Smells Like Teen Spirit', 'Nevermind (Deluxe Edition)', []],
  ['Around the World', 'Homework', []],
  ['Tribute', 'Tenacious D', []],
  ['Flip', 'X', []],
  ['Heroes (Single Version)', 'Heroes', []],
  ['Blinding Lights', 'After Hours', []],
  ['Slowed Down', 'X', []],
  ['Reverb (Interlude)', 'X', []],
  ['Demons', 'Night Visions', []],
  ['Demo Tape - Interlude', 'X', []],
  ['Somebody That I Used to Know (feat. Kimbra)', 'Making Mirrors', []],
  ['Session 32', 'Session 32 - Single', []],
  ['Mr. Brightside', 'Hot Fuss', []],
  ["Stayin' Alive", 'Saturday Night Fever (The Original Movie Sound Track)', []],
  ["Sweet Child O' Mine", 'Appetite for Destruction', []],
  ['Song - Instrumental', 'A', ['instrumental']],
  ['Unplugged', 'X', []],
  ['The Collection', 'A Private Collection', ['compilation']],
  ['Purple Rain', 'The Very Best of Prince', ['compilation']],
  ['Gold', 'Gold - Greatest Hits', ['compilation']],
  ['Karma Police', 'OK Computer OKNOTOK 1997 2017', []],
  ['Crazy in Love (feat. JAY-Z) [Homecoming Live]', 'Homecoming: The Live Album', ['live']],
  ["Long Live (Taylor's Version)", "Speak Now (Taylor's Version)", ['rerecording']],
  ['We Live In Brooklyn, Baby', 'X', []],
  ['Song (Sped Up)', 'A', ['altered']],
  ['Rehab (Live at BBC)', 'At the BBC', ['live']],
  ['Symphony No. 5', 'Orchestral Works', []],
  ['All Star', 'All Star Smash Hits', ['compilation']],
  ['Complicated', 'Let Go', []],
  ['Cover Girl', "Hangin' Tough", []],
  ['Remix to Ignition', 'X', []],
  // Further forms of the same patterns.
  ['Song (1999 Mix)', 'A', ['remix']],
  ['Song (Mono Mix)', 'A', []],
  ['Artist - Song live at Wembley', '', ['live']],
  ['Song live in Paris 1987', '', ['live']],
  ['Song (slowed + reverb)', 'A', ['altered']],
  ['Song slowed and reverb', '', ['altered']],
  ['Song', 'Live at Leeds', ['live']],
  ['Song', 'One Night Only (Live)', ['live']],
  ['Song', "No. 1's", ['compilation']],
  ['Song', 'A Tribute to Artist', ['cover']],
  ['Song', 'Song (Remixes)', ['remix']],
]

// Albums whose name says nothing about what they are. No check that reads
// names can know these; the service's own compilation mark, or the decision
// model, has to.
const NAME_SAYS_NOTHING: Array<[title: string, album: string, kind: RuleId]> = [
  ['Stairway to Heaven', 'Mothership', 'compilation'],
  ['Dancing Queen', 'ABBA Gold', 'compilation'],
  ['One More Time', 'Alive 2007', 'live'],
  ['Wonderwall', 'Stop the Clocks', 'compilation'],
]

test('realistic titles and albums are read as the kind of recording they are', () => {
  const wrong = TITLES.map(([title, album, kinds]) => ({
    title,
    album,
    want: [...kinds].sort(),
    got: kindsOf(titled(title, album)).sort(),
  })).filter((row) => JSON.stringify(row.got) !== JSON.stringify(row.want))
  assert.deepEqual(wrong, [])
})

test('an album whose name says nothing is caught by the service’s compilation mark', () => {
  for (const [title, album, kind] of NAME_SAYS_NOTHING) {
    assert.deepEqual(kindsOf(titled(title, album)), [], `${album} is not readable from its name`)
    if (kind === 'compilation')
      assert.deepEqual(kindsOf(titled(title, album, { compilation: true })), ['compilation'])
  }
})

test('a single named after its song is not judged by the words of that name', () => {
  assert.deepEqual(kindsOf(titled('Greatest Hits', 'Greatest Hits - Single')), [])
  assert.deepEqual(kindsOf(titled('Live Forever (feat. Guest)', 'Live Forever - Single')), [])
  // The version note of the song itself still counts.
  assert.deepEqual(kindsOf(titled('Song (Live)', 'Song (Live) - Single')), ['live'])
  // Another song on an album with such a name is still flagged.
  assert.deepEqual(kindsOf(titled('Other Song', 'Greatest Hits')), ['compilation'])
})

test('the rule switches decide which kinds become issues', () => {
  const live = titled('Song (Live at Wembley)', 'Greatest Hits')
  assert.deepEqual(eraIssues(live, DEFAULT_RULES), ['Live recording', 'Compilation album'])
  assert.deepEqual(
    eraIssues(live, { ...DEFAULT_RULES, flag: { ...DEFAULT_RULES.flag, live: false } }),
    ['Compilation album'],
  )
})

const by = (title: string): Track => ({ id: title, title, artist: 'A' })

test('a title keeps every word that names another recording', () => {
  // Pressing stamps and credits go.
  for (const title of [
    'Song (Remastered 2011)',
    'Song - 2011 Remaster',
    'Song (Mono)',
    'Song (Explicit)',
    'Song (feat. Guest)',
    'Song feat. Guest',
    'Song [2009 Stereo Mix]',
    'Song (Album Version)',
  ])
    assert.equal(titleKey(title), 'song', title)
  // A version word beside a stamp stays.
  for (const [title, key] of [
    ['Song (Explicit Remix)', 'song remix'],
    ['Song [Clean Bandit Remix]', 'song bandit remix'],
    ['Song (Remastered Live Version)', 'song live'],
    ['Song - 2011 Remastered Live', 'song live'],
    ['Song (with Strings)', 'song with strings'],
    ['Song feat. Guest (Live)', 'song live'],
    ['Song feat. Guest - Acoustic', 'song acoustic'],
  ])
    assert.equal(titleKey(title), key, title)
  const same = (a: string, b: string) =>
    sameTrack({ id: 'a', title: a, artist: 'A' }, { id: 'b', title: b, artist: 'A' })
  for (const other of [
    'Song (Explicit Remix)',
    'Song [Clean Bandit Remix]',
    'Song (Remastered Live Version)',
    'Song - 2011 Remastered Live',
    'Song (with Strings)',
    'Song (Live)',
    'Song - Live at Wembley',
    'Song pt. 2',
  ])
    assert.equal(same(other, 'Song'), false, other)
  // The same live cut under two stamps is still one recording.
  assert.equal(same('Song (Remastered Live Version)', 'Song (Live)'), true)
  assert.equal(same('Heroes - 2017 Remaster', '"Heroes"'), true)
  assert.equal(
    same('I Wanna Dance with Somebody (Who Loves Me)', 'I Wanna Dance with Somebody'),
    false,
  )
})

test('titles that normalise to nothing are not equal for being empty', () => {
  assert.equal(titleKey('Lyrics'), 'lyrics')
  assert.equal(titleKey('!!!'), '!!!')
  assert.equal(sameTrack(by('Lyrics'), by('')), false)
  assert.equal(sameTrack(by('!!!'), by('???')), false)
  assert.equal(sameTrack(by(''), by('')), false)
  assert.equal(sameTrack(by('!!!'), by('!!!')), true)
})

test('artists match by credit, not by a shared word', () => {
  assert.deepEqual(artistSet('Earth, Wind & Fire'), ['earth', 'wind', 'fire'])
  assert.deepEqual(artistSet('X Ambassadors'), ['x ambassadors'])
  assert.deepEqual(artistSet('A x B'), ['a', 'b'])
  assert.deepEqual(artistSet('Artist - Topic'), ['artist'])
  const pairs: Array<[string, string, boolean]> = [
    ['Wind', 'Earth, Wind & Fire', false],
    ['Fire', 'Earth, Wind & Fire', false],
    ['X Ambassadors', 'Ambassadors', false],
    ['Adele', 'Lionel Richie', false],
    ['A, B', 'B, C', false],
    ['Hall & Oates', 'Daryl Hall & John Oates', true],
    ['AC/DC', 'ACDC', true],
    ['Beyoncé', 'Beyonce', true],
    ['Florence + the Machine', 'Florence and the Machine', true],
    ['The Kid LAROI', 'The Kid LAROI & Justin Bieber', true],
    ['Queen & David Bowie', 'Queen', true],
    ['Queen & David Bowie', 'David Bowie, Queen', true],
    ['Tyler, The Creator', 'Tyler', true],
    ['Earth, Wind & Fire', 'Earth, Wind & Fire - Topic', true],
  ]
  for (const [a, b, same] of pairs) {
    assert.equal(sameArtist(a, b), same, `${a} / ${b}`)
    assert.equal(sameArtist(b, a), same, `${b} / ${a}`)
  }
})

test('what an uploader adds about the video is not part of the title', () => {
  for (const title of [
    'Song (Official Video)',
    'Song (Official Music Video)',
    'Song (Official Lyric Video)',
    'Song (Official 4K Video)',
    'Song (Official Audio)',
    'Song (Lyric Video)',
    'Song (Lyrics)',
    'Song (Audio)',
    'Song (Video)',
    'Song (Visualizer)',
    'Song [Official Visualiser]',
    'Song (HD)',
    'Song [HQ]',
    'Song [4K]',
    'Song (MV)',
    'Song [Official HD Video]',
    'Song (Official Video) [4K Remaster]',
    'Song (Official Video) [Explicit]',
    'Song - Official Video',
    'Song - Lyric Video',
    'Song (feat. Guest) (Official Video)',
  ]) {
    assert.equal(titleKey(title), 'song', title)
    assert.equal(sameTrack(by(title), by('Song')), true, title)
  }
  // A video note beside a version word does not hide the version.
  for (const [title, key] of [
    ['Song (Live) [Official Video]', 'song live'],
    ['Song (Official Live Video)', 'song official live video'],
    ['Song (Acoustic Video)', 'song acoustic video'],
    ['Song (Remix) (Audio)', 'song remix'],
    ['Song - Live - Official Video', 'song live'],
  ]) {
    assert.equal(titleKey(title), key, title)
    assert.equal(sameTrack(by(title), by('Song')), false, title)
  }
  // The same words as a name are kept.
  assert.equal(titleKey('Video Games'), 'video games')
  assert.equal(titleKey('Clean'), 'clean')
  assert.equal(titleKey('Audio'), 'audio')
  assert.notEqual(titleKey('Explicit'), titleKey('Clean'))
})

test('a credit beside a version word leaves the version word', () => {
  for (const [title, key] of [
    ['Song (Live feat. Guest)', 'song live'],
    ['Song (Remix feat. Guest)', 'song remix'],
    ['Song (feat. Guest Remix)', 'song remix'],
    ['Song [feat. Guest] (Remix)', 'song remix'],
    ['Song feat. Guest Remix', 'song remix'],
    ['Song ft. Guest Live at Wembley', 'song live at wembley'],
    ['Song (Acoustic) ft. Guest', 'song acoustic'],
    ['Song (with Guest) [Live]', 'song live'],
    ['Song (feat. Guest) - Live', 'song live'],
    ['Song (Remastered feat. Guest)', 'song'],
    ['Song (feat. Guest & Other)', 'song'],
    ['Song featuring Guest', 'song'],
  ]) {
    // "(with Guest)" is a credit here because the track lists Guest.
    assert.equal(titleKey(title, ['guest']), key, title)
    assert.equal(sameTrack(by(title), by('Song')), key === 'song', title)
  }
  assert.equal(sameTrack(by('Song (Live feat. Guest)'), by('Song (Live)')), true)
  assert.equal(sameTrack(by('Song feat. Guest Remix'), by('Song (Remix)')), true)
})

test('a pressing stamp after a dash goes wherever it stands', () => {
  for (const title of ['Song - Mono', 'Song - Stereo', 'Song - Mono Version', 'Song - Explicit'])
    assert.equal(titleKey(title), titleKey('Song (Mono)'), title)
  assert.equal(titleKey('Song - Remastered 2011 - Live'), titleKey('Song - Live'))
  assert.equal(titleKey('Song - Live - Remastered 2011'), titleKey('Song - Live'))
  assert.notEqual(titleKey('Song - Remastered 2011 - Live'), titleKey('Song'))
  // After a dash, "Stereo" beside other words is part of a name.
  assert.equal(titleKey('Artist - Stereo Hearts'), 'artist stereo hearts')
  assert.equal(titleKey('Song - 1999'), 'song 1999')
  assert.equal(titleKey('Song - Mix'), 'song mix')
})

test('one artist written in several ways is one artist', () => {
  const pairs: Array<[string, string, boolean]> = [
    ['!!!', '!!!', true],
    ['!!!', '???', false],
    ['', '', false],
    ['The Beatles', 'Beatles', true],
    ['The Weeknd', 'Weeknd', true],
    ['Earth, Wind & Fire', 'Earth Wind and Fire', true],
    ['Tyler, The Creator', 'Tyler the Creator', true],
    ['Queen Official', 'Queen', true],
    ['QueenVEVO', 'Queen', true],
    ['Queen - Topic', 'Queen', true],
    ['P!nk', 'Pink', true],
    ['Ke$ha', 'Kesha', true],
    ['Wham!', 'Wham', true],
    // A shared name is not the same artist.
    ['Wind', 'Earth, Wind & Fire', false],
    ['Wind', 'Earth Wind and Fire', false],
    ['Kanye West', 'JAY-Z & Kanye West', false],
    ['Sting', 'The Police', false],
    ['Andrew Bird', 'Bird', false],
    ['The Wailers', 'Bob Marley & The Wailers', false],
  ]
  for (const [a, b, same] of pairs) {
    assert.equal(sameArtist(a, b), same, `${a} / ${b}`)
    assert.equal(sameArtist(b, a), same, `${b} / ${a}`)
  }
})

test('a shared credited name counts only for one title of one length', () => {
  const otis = (artist: string, duration?: number, title = 'Otis'): Track => ({
    id: artist,
    title,
    artist,
    duration,
  })
  const joint = 'JAY-Z & Kanye West'
  assert.equal(sameTrack(otis(joint, 178), otis('Kanye West', 181)), true)
  assert.equal(
    sameTrack(otis('Rihanna', 200), otis('Rihanna, Kanye West & Paul McCartney', 203)),
    true,
  )
  // A shared name is weak evidence, so it needs both lengths.
  assert.equal(sameTrack(otis('Kanye West'), otis(joint)), false)
  assert.equal(sameTrack(otis('Kanye West', 178), otis(joint)), false)
  assert.equal(sameTrack(otis('Wind'), otis('Earth, Wind & Fire')), false)
  // Another length is another recording.
  assert.equal(sameTrack(otis('Kanye West', 178), otis(joint, 240)), false)
  // Another title, or a version of it.
  assert.equal(sameTrack(otis('Kanye West'), otis(joint, undefined, 'Otis (Live)')), false)
  assert.equal(sameTrack(otis('Kanye West'), otis(joint, undefined, 'Gotta Have It')), false)
  // No full name in common: a word of a name is not a name.
  assert.equal(sameTrack(otis('West'), otis(joint)), false)
  assert.equal(sameTrack(otis('Kanye'), otis(joint)), false)
  assert.equal(sameTrack(otis('Someone Else'), otis(joint)), false)
  // Recording codes, where both sides have one, still decide alone.
  assert.equal(
    sameTrack(
      { ...otis('Kanye West'), isrc: 'USAAA1100001' },
      { ...otis(joint), isrc: 'USBBB1100002' },
    ),
    false,
  )
})

// One table for what is, and is not, the plain title. Each row: a title as a
// service lists it, the title it is compared with, and whether they are one
// recording by name.
const SAME_TITLE: Array<[listed: string, plain: string, same: boolean]> = [
  // Video notes in other languages, and several in one bracket.
  ['Song (Video Oficial)', 'Song', true],
  ['Song (Vídeo Oficial)', 'Song', true],
  ['Song (Clip Officiel)', 'Song', true],
  ['Song (Clipe Oficial)', 'Song', true],
  ['Song (Offizielles Video)', 'Song', true],
  ['Song (Video Ufficiale)', 'Song', true],
  ['Song (Letra)', 'Song', true],
  ['Song (Paroles)', 'Song', true],
  ["Beggin' (Lyrics/Testo)", "Beggin'", true],
  ['Song (Audio Only)', 'Song', true],
  ['Song (Full Audio)', 'Song', true],
  ['Song - Full Audio', 'Song', true],
  ['Song (Full Video)', 'Song', true],
  ['Song M/V', 'Song', true],
  ['Song [M/V]', 'Song', true],
  ['Song (Official M/V)', 'Song', true],
  ['Take On Me (Official Video) [Remastered in 4K]', 'Take On Me', true],
  ['Song (Remastered in 2011)', 'Song', true],
  ['Song - Remastered in 4K', 'Song', true],
  ['Song (feat. Guest) (Full Audio)', 'Song', true],
  // A version word beside a note still names another recording.
  ['Song (Live Video)', 'Song', false],
  ['Song (Official Live Video)', 'Song', false],
  ['Song (Acoustic Video)', 'Song', false],
  ['Song (Live in 4K)', 'Song', false],
  ['Song (Video Oficial) [Live]', 'Song', false],
  ['Song (Clip Officiel) - Remix', 'Song', false],
  // "Full", "only" and "in" are notes only beside a note word.
  ['Song (Full Version)', 'Song', false],
  ['Song (Full Length)', 'Song', false],
  ['Song (Full Album Version)', 'Song', false],
  ['Song (Full)', 'Song', false],
  ['Song (Only)', 'Song', false],
  ['Song - Only', 'Song', false],
  ['Song (In)', 'Song', false],
  // A guest whose name holds a version word.
  ['Song (feat. Mix Master Mike)', 'Song', true],
  ['Song (feat. Live Aid Choir)', 'Song', true],
  ['Song feat. Cover Drive', 'Song', true],
  ['Song (feat. Dub FX)', 'Song', true],
  ['Song (feat. Demo Taped)', 'Song', true],
  ['I Like It (feat. Remix King)', 'I Like It', true],
  ['Song feat. Mix Master Mike (Official Video)', 'Song', true],
  ['Song (feat. Live)', 'Song', true],
  ['Song (feat. Little Mix)', 'Song', true],
  ['Song feat. Little Mix', 'Song', true],
  ['Song (feat. Live Aid Choir) [Live]', 'Song (Live)', true],
  ['Song (feat. Live Aid Choir) [Live]', 'Song', false],
  // A version word at the end of a credit is kept.
  ['Song (Live feat. Guest)', 'Song', false],
  ['Song (Remix feat. Guest)', 'Song', false],
  ['Song (feat. Guest Remix)', 'Song', false],
  ['Song feat. Guest Remix', 'Song', false],
  ['Song feat. Guest Remix (Official Video)', 'Song', false],
  ['Song (feat. Guest Extended Mix)', 'Song', false],
  ['Song (feat. Guest Radio Edit)', 'Song', false],
  ['Song ft. Guest Live at Wembley', 'Song', false],
  ['Song (Live feat. Guest)', 'Song (Live)', true],
  ['Song (Remix feat. Guest)', 'Song (Remix)', true],
  ['Song (feat. Guest Remix)', 'Song (Remix)', true],
  ['Song feat. Guest Remix', 'Song (Remix)', true],
  // A guest name that ENDS in a version word cannot be told from a version
  // note. It is kept different from the plain title, so a person decides.
  // "Little Mix" above is the listed exception.
  ['Song (feat. DJ Mix)', 'Song', false],
  ['Song (feat. DJ Mix)', 'Song (Mix)', true],
  ['Song (feat. Little Remix)', 'Song', false],
  // Punctuation.
  ["Don't Stop Me Now", 'Dont Stop Me Now', true],
  ['Don’t Stop Me Now', "Don't Stop Me Now", true],
  ["Rock 'n' Roll", 'Rock n Roll', true],
  ['Rock & Roll', 'Rock and Roll', true],
  ["Summer of '69", 'Summer of 69', true],
  ["Don't Stop", 'Don Stop', false],
]

test('the table of titles that are, and are not, the plain title', () => {
  assert.equal(SAME_TITLE.length >= 30, true)
  for (const [listed, plain, same] of SAME_TITLE) {
    assert.equal(titleKey(listed) === titleKey(plain), same, `${listed} / ${plain}`)
    assert.equal(sameTrack(by(listed), by(plain)), same, `${listed} / ${plain}`)
  }
})

test('a guest whose name holds a version word is still only a guest', () => {
  for (const [title, key] of [
    ['Song (feat. Mix Master Mike)', 'song'],
    ['Song (feat. Live Aid Choir)', 'song'],
    ['Song feat. Cover Drive', 'song'],
    ['Song feat. Dub FX - Live', 'song live'],
    ['Song (feat. Little Mix) [Remix]', 'song remix'],
    ['Song (feat. Guest Extended Mix)', 'song extended mix'],
    ['Song (feat. Guest Live Acoustic)', 'song live acoustic'],
    // Ambiguous, so the word is kept. See the note in matching.ts.
    ['Song (feat. DJ Mix)', 'song mix'],
  ])
    assert.equal(titleKey(title), key, title)
})

test('an artist’s name is spelled out and keeps every word of it', () => {
  assert.deepEqual(artistSet('Ty Dolla $ign'), ['ty dolla sign'])
  assert.deepEqual(artistSet('Joey Bada$$'), ['joey badass'])
  assert.deepEqual(artistSet('A$AP Rocky'), ['asap rocky'])
  assert.deepEqual(artistSet('With Confidence'), ['with confidence'])
  assert.deepEqual(artistSet('And One'), ['and one'])
  assert.deepEqual(artistSet('Brandy with Monica'), ['brandy', 'monica'])
  assert.deepEqual(artistSet('Lyrics Born'), ['lyrics born'])
  assert.deepEqual(artistSet("Guns N' Roses"), ['guns n roses'])
  const pairs: Array<[string, string, boolean]> = [
    ['Ty Dolla $ign', 'Ty Dolla Sign', true],
    ['Joey Bada$$', 'Joey Badass', true],
    ['Ke$ha', 'Kesha', true],
    ['With Confidence', 'Confidence', false],
    ['Lyrics Born', 'Born', false],
    ['The The', 'The', false],
    ['The The', 'the the', true],
    ['The The', 'The The & Guest', true],
    ['The Beatles', 'Beatles', true],
    ['Brandy with Monica', 'Brandy & Monica', true],
    ["D'Angelo", 'DAngelo', true],
    ['Me First and the Gimme Gimmes', 'Me First & The Gimme Gimmes', true],
  ]
  for (const [a, b, same] of pairs) {
    assert.equal(sameArtist(a, b), same, `${a} / ${b}`)
    assert.equal(sameArtist(b, a), same, `${b} / ${a}`)
  }
})

test('video notes in more languages and forms leave the plain title', () => {
  const rows: Array<[listed: string, plain: string, same: boolean]> = [
    ['Song (Offizielles Musikvideo)', 'Song', true],
    ['Song (Video Musical Oficial)', 'Song', true],
    ['Song (Con Letra)', 'Song', true],
    ['Song (Official Animated Video)', 'Song', true],
    ['Song (Vertical Video)', 'Song', true],
    ['Song (Pseudo Video)', 'Song', true],
    ['Song [HD Upgrade]', 'Song', true],
    ['Song (Official Video) [HD Upgrade]', 'Song', true],
    // A producer is a credit, and so is a guest after "with" or "w/" whom
    // the artist field of either track names (`listed` below).
    ['Song (prod. X)', 'Song', true],
    ['Song (Prod. by X)', 'Song', true],
    ['Song (Produced by X)', 'Song', true],
    ['Song w/ Guest', 'Song', true],
    ['Song (w/ Guest)', 'Song', true],
    ['Song w/ Guest (Live)', 'Song (Live)', true],
    ['Song w/ Guest (Live)', 'Song', false],
    ['Song (with Band of Horses)', 'Song', true],
    // An arrangement is another recording, however "with" is written.
    ['Song (with Full Band)', 'Song', false],
    ['Song (with the London Symphony Orchestra)', 'Song', false],
    ['Song (w/ Strings)', 'Song', false],
    ['Song w/ Strings', 'Song', false],
    // Cannot be told from a remix by the guest, so it is left for a person.
    ['Song w/ Guest Remix', 'Song', false],
    // A version note beside a "with" or producer credit is kept, and the
    // credit alone goes: the key is that of "Song (Remix)".
    ['Song (with Guest Remix)', 'Song', false],
    ['Song (with Guest Remix)', 'Song (Remix)', true],
    ['Song (with Guest - Live)', 'Song', false],
    ['Song (with Guest - Live)', 'Song (Live)', true],
    ['Song (with Guest Live)', 'Song (Live)', true],
    ['Song (with Guest Acoustic)', 'Song', false],
    ['Song (with Guest Acoustic)', 'Song (Acoustic)', true],
    ['Song (w/ Guest Remix)', 'Song', false],
    ['Song (w/ Guest Remix)', 'Song (Remix)', true],
    ['Song (with Guest Live at Wembley)', 'Song (Live at Wembley)', true],
    ['Song (with Guest - Remastered Live)', 'Song (Live)', true],
    ['Song (with Guest - 2011 Remaster)', 'Song', true],
    ['Song (Prod. X Remix)', 'Song', false],
    ['Song (Prod. X Remix)', 'Song (Remix)', true],
    ['Song (Prod. by X - Instrumental)', 'Song', false],
    ['Song (Prod. by X - Instrumental)', 'Song (Instrumental)', true],
    ['Song (prod. X instrumental)', 'Song (Instrumental)', true],
    ['Song (prod. X - Live Session 2)', 'Song', false],
    ['Song (prod. X) (Remix)', 'Song (Remix)', true],
    ['Song (Produced by X) [Live]', 'Song', false],
    // After "feat." and "prod." a name follows, so a version word that is
    // not at the end belongs to the name.
    ['Song (feat. Mix Master Mike)', 'Song', true],
    ['Song (prod. Remix Lab Productions)', 'Song', true],
    ['Song (prod. Live)', 'Song', true],
    ['Song (with Little Mix)', 'Song', true],
    ['Song (with Justin Bieber)', 'Song', true],
    // After "with" it may be a name or not ("with Live Drums"). No artist
    // field names these, so the bracket stays and a person decides.
    ['Song (with Mix Master Mike)', 'Song', false],
    ['Song (with Live Aid Choir)', 'Song', false],
    ['Song (with Live)', 'Song', false],
    // "with" and words that are no guest: part of the title, or another cut.
    ['Song (With Intro)', 'Song', false],
    ['Song w/ Intro', 'Song', false],
    ['Stay (With Me)', 'Stay', false],
    ['Dance (With Somebody)', 'Dance', false],
    ['Alone (With You)', 'Alone', false],
    ['Song w/ You', 'Song', false],
    // "w/o" is "without", not "w/" and a guest.
    ['Song w/o You', 'Song', false],
    ['Song w/out You', 'Song', false],
    ['Song (w/o Drums)', 'Song', false],
    ['Song w/o You', 'Song w/ You', false],
    // Songs that are called what a note says.
    ['Animated', 'Animated (Official Animated Video)', true],
    ['Vertical', 'Vertical (Vertical Video)', true],
    ['Upgrade', 'Upgrade [HD Upgrade]', true],
    ['Musical', 'Musical (Video Musical Oficial)', true],
    ['Pseudo', 'Pseudo (Pseudo Video)', true],
    ['Con Te Partirò', 'Con Te Partirò (Con Letra)', true],
    ['Animated', 'Vertical', false],
    ['Upgrade', 'Musical', false],
    ['Pseudo', 'Animated', false],
    ['Con Te Partirò', 'Te Partirò', false],
    ['Animated Video', 'Video', false],
    ['Vertical Horizon', 'Horizon', false],
    ['Musical Chairs', 'Chairs', false],
    ['Producer', 'Producer (prod. X)', true],
    ['Song (Product)', 'Song', false],
    // These words are a note only beside a video note. Alone, or beside
    // another word, the bracket may name another recording and is kept.
    ['Song (Animated)', 'Song', false],
    ['Song (Animated Version)', 'Song', false],
    ['Song (Vertical)', 'Song', false],
    ['Song (Musical)', 'Song', false],
    ['Song (Musical Version)', 'Song', false],
    ['Song (Upgrade)', 'Song', false],
    ['Song (Pseudo)', 'Song', false],
    ['Song (Con Orquesta)', 'Song', false],
    ['Song - Vertical', 'Song', false],
    ['Song - Vertical Video', 'Song', true],
  ]
  const listed = ['guest', 'justinbieber', 'bandofhorses']
  for (const [title, plain, same] of rows)
    assert.equal(titleKey(title, listed) === titleKey(plain, listed), same, `${title} / ${plain}`)
})

test('a note word is dropped only as a note, never from inside a title', () => {
  const rows: Array<[listed: string, plain: string, same: boolean]> = [
    ['Lyrics to Go', 'To Go', false],
    ['Lyrics', 'Lyrics (Lyric Video)', true],
    ['Lyrics', 'Lyric', false],
    ['Lyrics', '', false],
    ['Lyric Street', 'Street', false],
    ['My Lyrics Book', 'My Book', false],
    ['Official Video Girl', 'Girl', false],
    ['Official Audio Dreams', 'Dreams', false],
    // At the end, after the title, it is a note.
    ['Song Lyrics', 'Song', true],
    ['The Lyrics', 'The', false],
    ['The Lyrics', 'The Lyrics', true],
    ['Song Official Video', 'Song', true],
    ['Song Official Music Video', 'Song', true],
    ['Song Official Lyric Video', 'Song', true],
    ['Song Official Audio', 'Song', true],
    ['Song | Official Video', 'Song', true],
    ['Song (Lyrics)', 'Song', true],
    ['Song - Lyrics', 'Song', true],
    // The other note words were never dropped bare, and still are not.
    ['Song Audio', 'Song', false],
    ['Song Video', 'Song', false],
    ['Song HD', 'Song', false],
    ['Audio Song', 'Song', false],
    ['Video Games', 'Games', false],
    ['HD Dreams', 'Dreams', false],
    ['Clean Up', 'Up', false],
  ]
  for (const [listed, plain, same] of rows)
    assert.equal(titleKey(listed) === titleKey(plain), same, `${listed} / ${plain}`)
  assert.equal(titleKey('Lyrics to Go'), 'lyrics to go')
})

test('a leading "and" is part of an artist’s name', () => {
  const pairs: Array<[string, string, boolean]> = [
    ['And One', 'One', false],
    ['And One', 'And One', true],
    ['And One', 'and one', true],
    ['Above and Beyond', 'Above & Beyond', true],
    ['Earth, Wind & Fire', 'Earth Wind and Fire', true],
    ['Hootie and the Blowfish', 'Hootie & The Blowfish', true],
    [
      'And You Will Know Us by the Trail of Dead',
      '...And You Will Know Us by the Trail of Dead',
      true,
    ],
  ]
  for (const [a, b, same] of pairs) {
    assert.equal(sameArtist(a, b), same, `${a} / ${b}`)
    assert.equal(sameArtist(b, a), same, `${b} / ${a}`)
  }
})

// Round 6. The worst error is a false match, so each kind of credit bracket
// is checked against every phrase that must keep the title apart.
const VERSION_NOTES = [
  'Remix',
  'Live',
  'Acoustic',
  'Extended Mix',
  'Sped Up',
  'Slowed + Reverb',
  'Reimagined',
  'Redux',
  'Flip',
  'VIP',
  'Re-Recorded',
  'Pt. 2',
  'Part 2',
  'Part II',
  'Take 2',
  '8D Audio',
  'Bass Boosted',
  'Interlude',
  'Korean Ver.',
  'Piano Version',
  'Alternate Version',
  'Unplugged',
  'Stripped',
  'A Cappella',
  'Radio Edit',
  'Bootleg',
]
const CREDIT_LEADS = ['feat. Guest', 'ft. Guest', 'featuring Guest', 'with Guest', 'w/ Guest']
const PRODUCER_LEADS = ['prod. Guest', 'Prod. by Guest', 'Produced by Guest']

test('a version note in the same bracket as a credit keeps the title apart', () => {
  // The guest is on the artist field, so "with Guest" is a confirmed credit:
  // the hardest case for the version note.
  const main = (title: string): Track => ({ id: title, title, artist: 'Main & Guest' })
  for (const lead of [...CREDIT_LEADS, ...PRODUCER_LEADS])
    for (const note of VERSION_NOTES)
      for (const title of [`Song (${lead} ${note})`, `Song [${lead} ${note}]`]) {
        assert.notEqual(titleKey(title, ['guest']), 'song', title)
        assert.equal(sameTrack(main(title), main('Song')), false, title)
        assert.equal(sameTrack(main(title), main(`Song (${lead})`)), false, title)
      }
})

test('after a dash inside a credit bracket everything is kept, whatever the words', () => {
  const main = (title: string): Track => ({ id: title, title, artist: 'Main & Guest' })
  for (const lead of [...CREDIT_LEADS, ...PRODUCER_LEADS])
    for (const note of [...VERSION_NOTES, 'A COLORS SHOW', 'Spanish Version', 'From the Vault']) {
      const title = `Song (${lead} - ${note})`
      assert.notEqual(titleKey(title, ['guest']), 'song', title)
      assert.equal(sameTrack(main(title), main('Song')), false, title)
    }
  // Only a pressing stamp or a video note after the dash leaves the plain title.
  for (const lead of [...CREDIT_LEADS, ...PRODUCER_LEADS])
    for (const note of ['2011 Remaster', 'Remastered', 'Official Video']) {
      const title = `Song (${lead} - ${note})`
      assert.equal(titleKey(title, ['guest']), 'song', title)
    }
  assert.equal(titleKey('Song (feat. Guest - Reimagined)'), titleKey('Song (Reimagined)'))
  assert.equal(titleKey('Song (feat. Guest Pt. 2)'), titleKey('Song (Pt. 2)'))
  assert.equal(titleKey('Song (Prod. X VIP)'), titleKey('Song (VIP)'))
  assert.equal(titleKey('Song (with Guest Part 2)', ['guest']), titleKey('Song (Part 2)'))
  // The new version words do nothing outside a version position.
  for (const title of ['Part of Me', 'Take On Me', 'Piano Man', 'Flip', 'VIP', 'Interlude'])
    assert.equal(titleKey(title), title.toLowerCase(), title)
  // A name is not cut at a word that only looks like a version word.
  for (const title of [
    'Song (feat. Take 6)',
    'Song (feat. Gladys Knight & Take 6)',
    'Song (feat. Lil Flip)',
    'Song (feat. Arvo Pärt)',
    'Song (feat. The Piano Guys)',
    'Song (feat. Little Mix)',
  ])
    assert.equal(titleKey(title), 'song', title)
})

const WITH_SUBTITLES = [
  'With Arms Wide Open',
  'With or Without You',
  'With the Lights Out',
  'With All My Heart',
  'With Myself',
  'With Friends',
  'With This Ring',
  'With Spoken Intro',
  'With Rap',
  'With Drums',
  'With Count-In',
  'With God on Our Side',
  'With Every Beat of My Heart',
  'With Nothing',
  'With Each Other',
  'With Me',
  'With You',
  'With A Smile',
  'With Love',
  'With Intro',
  'With Strings',
  'with Guest',
  'w/ Guest',
  'w/ Friends',
  'with Mix Master Mike',
]

test('"(with …)" stays in the title unless an artist field confirms the guest', () => {
  const creed = (title: string): Track => ({ id: title, title, artist: 'Creed', duration: 200 })
  for (const subtitle of WITH_SUBTITLES)
    for (const title of [`Higher (${subtitle})`, `Higher [${subtitle}]`]) {
      // No artists known: always distinct.
      assert.notEqual(titleKey(title), 'higher', title)
      // The artist field does not name what follows "with": distinct, and a
      // search result with the plain title is not chosen automatically.
      assert.equal(sameTrack(creed(title), creed('Higher')), false, title)
      assert.equal(sameTrack(creed('Higher'), creed(title)), false, title)
      assert.equal(chooseMatch(creed(title), [creed('Higher')]).target, undefined, title)
      // The same title on both sides is of course the same track.
      assert.equal(sameTrack(creed(title), creed(title)), true, title)
    }
  for (const title of ['Song w/ Guest', 'Song w/Guest', 'Song w/ Guest Remix', 'Song w/ Friends']) {
    assert.notEqual(titleKey(title), 'song', title)
    assert.equal(sameTrack(by(title), by('Song')), false, title)
  }
})

test('a guest after "with" is a credit when either track lists them as an artist', () => {
  const track = (title: string, artist: string): Track => ({ id: title + artist, title, artist })
  const rows: Array<[title: string, artist: string, other: string, otherArtist: string, boolean]> =
    [
      // The guest is on the same track's artist field.
      ['Song (with Guest)', 'Main & Guest', 'Song', 'Main', true],
      ['Song (w/ Guest)', 'Main, Guest', 'Song', 'Main', true],
      ['Song w/ Guest', 'Main & Guest', 'Song', 'Main', true],
      ['Song [with Guest]', 'Main feat. Guest', 'Song', 'Main', true],
      // The guest is on the other track's artist field.
      ['Song (with Guest)', 'Main', 'Song', 'Main & Guest', true],
      ['Song (with Guest)', 'Main', 'Song (feat. Guest)', 'Main, Guest', true],
      ['STAY (with Justin Bieber)', 'The Kid LAROI', 'Stay', 'The Kid LAROI & Justin Bieber', true],
      ['Song (with The Guests)', 'Main', 'Song', 'Main & Guests', true],
      ['Song (with A & B)', 'Main, A & B', 'Song', 'Main', true],
      // The other title credits the same guest.
      ['Song (with Guest)', 'Main', 'Song (feat. Guest)', 'Main', true],
      // Nobody lists the guest: a person decides.
      ['Song (with Guest)', 'Main', 'Song', 'Main', false],
      ['Song w/ Guest', 'Main', 'Song', 'Main', false],
      ['Song (with Guest)', 'Main & Other', 'Song', 'Main', false],
      // Every name in the bracket has to be listed.
      ['Song (with A & B)', 'Main & A', 'Song', 'Main', false],
      ['Die (With A Smile)', 'Main', 'Die', 'Main', false],
      ['Song (with A Great Big World)', 'Main & A Great Big World', 'Song', 'Main', true],
      ['Song (with A$AP Rocky)', 'Main', 'Song', 'Main, A$AP Rocky', true],
      // Both sides carry the bracket: equal as written.
      ['Song (with Guest)', 'Main', 'Song (with Guest)', 'Main', true],
      ['Song (with Guest)', 'Main', 'Song (With Guest)', 'Main & Guest', true],
      // A confirmed credit still keeps the version note beside it.
      ['Song (with Guest Remix)', 'Main & Guest', 'Song', 'Main', false],
      ['Song (with Guest Remix)', 'Main & Guest', 'Song (Remix)', 'Main', true],
      ['Song (with Guest - Live)', 'Main & Guest', 'Song', 'Main', false],
      ['Song (with Guest - Live)', 'Main & Guest', 'Song (Live)', 'Main', true],
      ['Song (with Guest - Reimagined)', 'Main & Guest', 'Song', 'Main', false],
      ['Song (with Guest - 2011 Remaster)', 'Main & Guest', 'Song', 'Main', true],
      ['Song (with Guest) [Live]', 'Main & Guest', 'Song (Live)', 'Main', true],
      ['Song w/ Guest (Live)', 'Main & Guest', 'Song (Live)', 'Main', true],
      ['Song w/ Guest (Live)', 'Main & Guest', 'Song', 'Main', false],
      ['Song w/ Guest Remix', 'Main & Guest', 'Song (Remix)', 'Main', true],
      // A listed artist whose name ends in a version word is a name.
      ['Song (with DJ Mix)', 'Main & DJ Mix', 'Song', 'Main', true],
      ['Song (with Mix Master Mike)', 'Main & Mix Master Mike', 'Song', 'Main', true],
      // A well-known act needs no artist field.
      ['Song (with Little Mix)', 'Main', 'Song', 'Main', true],
      // A pronoun or an arrangement is never a credit, whoever the artists are.
      ['Stay (With Me)', 'You & Me', 'Stay', 'You & Me', false],
      ['Song (with Strings)', 'Main & Strings', 'Song', 'Main', false],
      [
        'Song (with the London Symphony Orchestra)',
        'Main & London Symphony Orchestra',
        'Song',
        'Main',
        false,
      ],
      // A subtitle is not a credit because the artist has a similar word.
      ['Higher (With Arms Wide Open)', 'Creed', 'Higher', 'Creed', false],
      ['Song (With Friends)', 'Main & Friend', 'Song', 'Main', false],
    ]
  for (const [title, artist, other, otherArtist, same] of rows) {
    const [a, b] = [track(title, artist), track(other, otherArtist)]
    const label = `${title} by ${artist} / ${other} by ${otherArtist}`
    assert.equal(sameTrack(a, b), same, label)
    assert.equal(sameTrack(b, a), same, label)
    // A search result is chosen automatically only for the same rows.
    assert.equal(Boolean(chooseMatch(a, [b]).target), same, label)
    assert.equal(Boolean(chooseMatch(b, [a]).target), same, label)
  }
})

test('a version inside nested brackets is kept', () => {
  const rows: Array<[listed: string, plain: string, same: boolean]> = [
    ['Song (feat. A (Live))', 'Song', false],
    ['Song (feat. A (Live))', 'Song (Live)', true],
    ['Song [feat. A (Remix)]', 'Song', false],
    ['Song [feat. A (Remix)]', 'Song (Remix)', true],
    ['Song (Remix (feat. A))', 'Song (Remix)', true],
    ['Song (Remix (feat. A))', 'Song', false],
    ['Song (with A (Live))', 'Song', false],
    ['Song ((Live))', 'Song', false],
    ['Song (Official Video (Live))', 'Song (Live)', true],
    ['Song (Official Video (Live))', 'Song', false],
    ['Song (feat. A (Official Video))', 'Song', true],
    ['Song (feat. A [2011 Remaster])', 'Song', true],
    ['Song (feat. A (Live)) [Remastered]', 'Song (Live)', true],
    // A bracket that never closes is read as plain text.
    ['Song (Live', 'Song', false],
    ['Song (feat. A', 'Song', true],
    ['Song (feat. A (Live)', 'Song', false],
  ]
  for (const [listed, plain, same] of rows)
    assert.equal(titleKey(listed) === titleKey(plain), same, `${listed} / ${plain}`)
  assert.equal(titleKey('Song (feat. A (Live))'), 'song live')
  assert.equal(titleKey('Song [feat. A (Remix)]'), 'song remix')
})

test('"No Lyrics" and "Music Only" say the vocals are gone', () => {
  const rows: Array<[listed: string, plain: string, same: boolean]> = [
    ['No Lyrics', 'No', false],
    ['Song - No Lyrics', 'Song', false],
    ['Song (No Lyrics)', 'Song', false],
    ['Song Without Lyrics', 'Song Without', false],
    ['Song (Music Only)', 'Song', false],
    ['Song - Music Only', 'Song', false],
    ['Song [Music Only]', 'Song', false],
    // Still video notes.
    ['Song (Audio Only)', 'Song', true],
    ['Song (Music Video)', 'Song', true],
    ['Song (with Lyrics)', 'Song', true],
    ['Song w/ Lyrics', 'Song', true],
    ['Song Lyrics', 'Song', true],
  ]
  for (const [listed, plain, same] of rows)
    assert.equal(titleKey(listed) === titleKey(plain), same, `${listed} / ${plain}`)
  assert.equal(titleKey('No Lyrics'), 'no lyrics')
})

test('brackets of other scripts are brackets', () => {
  const rows: Array<[listed: string, plain: string, same: boolean]> = [
    ['曲名【Official Video】', '曲名', true],
    ['曲名（Official Video）', '曲名', true],
    ['曲名［Official Video］', '曲名', true],
    ['曲名「Official Video」', '曲名', true],
    ['曲名 (Official Video)', '曲名', true],
    ['Song【MV】', 'Song', true],
    ['Song【feat. Guest】', 'Song', true],
    ['曲名【Live】', '曲名', false],
    ['曲名（Live）', '曲名', false],
    ['曲名「Remix」', '曲名', false],
    ['曲名【Live】', '曲名 (Live)', true],
    ['曲名', '別曲', false],
  ]
  for (const [listed, plain, same] of rows)
    assert.equal(titleKey(listed) === titleKey(plain), same, `${listed} / ${plain}`)
})

test('"x" separates two artists only when a name follows it', () => {
  assert.deepEqual(artistSet('Lil Nas X & Jack Harlow'), ['lil nas x', 'jack harlow'])
  assert.deepEqual(artistSet('Lil Nas X feat. Billy Ray Cyrus'), ['lil nas x', 'billy ray cyrus'])
  assert.deepEqual(artistSet('Lil Nas X, Jack Harlow'), ['lil nas x', 'jack harlow'])
  assert.deepEqual(artistSet('Generation X & Billy Idol'), ['generation x', 'billy idol'])
  assert.deepEqual(artistSet('Malcolm X and Friends'), ['malcolm x', 'friends'])
  assert.deepEqual(artistSet('Lil Nas X'), ['lil nas x'])
  assert.deepEqual(artistSet('Chloe x Halle'), ['chloe', 'halle'])
  assert.deepEqual(artistSet('Marshmello x Bastille'), ['marshmello', 'bastille'])
  assert.deepEqual(artistSet('A x B x C'), ['a', 'b', 'c'])
  // Other separators.
  assert.deepEqual(artistSet('A / B'), ['a', 'b'])
  assert.deepEqual(artistSet('A vs. B'), ['a', 'b'])
  assert.deepEqual(artistSet('A vs B'), ['a', 'b'])
  assert.deepEqual(artistSet('A、B'), ['a', 'b'])
  assert.deepEqual(artistSet('A，B'), ['a', 'b'])
  assert.deepEqual(artistSet('AC/DC'), ['ac dc'])
  assert.deepEqual(artistSet('Earth, Wind & Fire'), ['earth', 'wind', 'fire'])
  // The same name written again in another script.
  assert.deepEqual(artistSet('BTS (방탄소년단)'), ['bts'])
  assert.deepEqual(artistSet('Nirvana (UK)'), ['nirvana uk'])
  const pairs: Array<[string, string, boolean]> = [
    ['Lil Nas X', 'Lil Nas X & Jack Harlow', true],
    ['Lil Nas X', 'Lil Nas X feat. Billy Ray Cyrus', true],
    ['Lil Nas', 'Lil Nas X & Jack Harlow', false],
    ['Jack Harlow', 'Lil Nas X & Jack Harlow', false],
    ['Generation X & Billy Idol', 'Generation', false],
    ['Generation X', 'Generation X & Billy Idol', true],
    ['Malcolm X and Friends', 'Malcolm', false],
    ['Chloe x Halle', 'Chloe', true],
    ['X Ambassadors', 'Ambassadors', false],
    ['AC/DC', 'ACDC', true],
    ['AC/DC', 'AC', false],
    ['A / B', 'A', true],
    ['A vs. B', 'A', true],
    ['A、B', 'A', true],
    ['BTS', 'BTS (방탄소년단)', true],
    ['Nirvana', 'Nirvana (UK)', false],
    ['Earth, Wind & Fire', 'Earth Wind and Fire', true],
    ['Wind', 'Earth, Wind & Fire', false],
  ]
  for (const [a, b, same] of pairs) {
    assert.equal(sameArtist(a, b), same, `${a} / ${b}`)
    assert.equal(sameArtist(b, a), same, `${b} / ${a}`)
  }
  const baby = (artist: string): Track => ({
    id: artist,
    title: 'INDUSTRY BABY',
    artist,
    duration: 212,
  })
  assert.equal(sameTrack(baby('Lil Nas X & Jack Harlow'), baby('Lil Nas X')), true)
  assert.equal(
    chooseMatch(baby('Lil Nas X & Jack Harlow'), [baby('Lil Nas X')]).target?.artist,
    'Lil Nas X',
  )
})

test('a version note after a dash on a YouTube title is not read as the song', async () => {
  const { youtubeTrack } = await import('../lib/bridge/providers.ts')
  const read = (title: string, channelTitle = 'Artist - Topic') => {
    const track = youtubeTrack({ id: 'v', snippet: { title, channelTitle } })
    return [track.artist, track.title]
  }
  for (const note of [
    'Sped Up',
    'Unplugged',
    'Reprise',
    'From "Movie"',
    'Slowed',
    'Slowed + Reverb',
    'Piano Version',
    'Acoustic Session',
    'Live in Paris',
    'Edit',
    'Reimagined',
    'Pt. 2',
    'Remix',
    'Remastered 2011',
    'Official Video',
  ]) {
    assert.equal(isVersionNote(note) || /remaster|official/i.test(note), true, note)
    assert.deepEqual(read(`Song - ${note}`), ['Artist', `Song - ${note}`], note)
  }
  // A name stays a name.
  for (const [title, artist, song] of [
    ['Billy Joel - Piano Man', 'Billy Joel', 'Piano Man'],
    ['a-ha - Take On Me', 'a-ha', 'Take On Me'],
    ['Katy Perry - Part of Me', 'Katy Perry', 'Part of Me'],
    ['Song - Guest Remix', 'Song', 'Guest Remix'],
  ]) {
    assert.equal(isVersionNote(song), false, song)
    assert.deepEqual(read(title, 'Uploader'), [artist, song], title)
  }
  // "Live à" is a note, "Live a" begins a song.
  for (const note of ['Live à Paris', 'Live a\u0300 Paris', 'LIVE À BERCY', 'Live au Zénith'])
    assert.equal(isVersionNote(note), true, note)
  for (const song of ['Live a Little', 'Live a Lie']) {
    assert.equal(isVersionNote(song), false, song)
    assert.deepEqual(read(`Kenny Chesney - ${song}`, 'Uploader'), ['Kenny Chesney', song])
  }
  // The channel's own name on the left is always the artist.
  assert.deepEqual(read('Artist - Unplugged', 'Artist'), ['Artist', 'Unplugged'])
})

test('the artist’s own channel is the artist, whatever suffix the service gave it', async () => {
  const { youtubeTrack } = await import('../lib/bridge/providers.ts')
  const read = (title: string, channelTitle: string) => {
    const track = youtubeTrack({ id: 'v', snippet: { title, channelTitle } })
    return [track.artist, track.title]
  }
  // The right-hand part reads like a version note, so only the channel's
  // name says that the left-hand part is the artist.
  for (const [title, channel, artist, song] of [
    ['Depeche Mode - Stripped (Official Video)', 'DepecheModeVEVO', 'Depeche Mode', 'Stripped'],
    ['Rammstein - Stripped (Official Video)', 'Rammstein Official', 'Rammstein', 'Stripped'],
    ['Ariana Grande - piano', 'ArianaGrandeVevo', 'Ariana Grande', 'piano'],
    ['Drake - Karaoke', 'DrakeVEVO', 'Drake', 'Karaoke'],
    ['Regina Spektor - Edit', 'Regina Spektor Official', 'Regina Spektor', 'Edit'],
    ['Coldplay - Reverb', 'Coldplay Official', 'Coldplay', 'Reverb'],
    ['Billie Eilish - Interlude', 'BillieEilishVEVO', 'Billie Eilish', 'Interlude'],
    ['Artist - Part 2', 'ArtistVEVO', 'Artist', 'Part 2'],
  ]) {
    const [readArtist, readTitle] = read(title, channel)
    assert.equal(readArtist, artist, title)
    assert.equal(titleKey(readTitle), titleKey(song), title)
  }
  // Another uploader's channel says nothing, and the note stays with the song.
  assert.deepEqual(read('Song - Unplugged', 'SomeoneElseVEVO'), [
    'SomeoneElseVEVO',
    'Song - Unplugged',
  ])
  assert.deepEqual(read('Song - Edit', 'Other Official'), ['Other Official', 'Song - Edit'])
})

test('a part number is read the same however it is written', () => {
  for (const [a, b] of [
    ['Another Brick in the Wall, Pt. 2', 'Another Brick in the Wall (Part II)'],
    ['Song Pt. 2', 'Song Part Two'],
    ['Song - Pt 2', 'Song [Pt. II]'],
    ['Song Pt.2', 'Song, Part 2'],
    ['Song Part X', 'Song Pt. 10'],
    ['Song Part One', 'Song (Part I)'],
  ])
    assert.equal(titleKey(a), titleKey(b), `${a} / ${b}`)
  for (const [a, b] of [
    ['Song', 'Song, Pt. 2'],
    ['Song, Pt. 1', 'Song, Pt. 2'],
    ['Another Brick in the Wall, Pt. 2', 'Another Brick in the Wall'],
    ['Song Pts. 1 & 2', 'Song Pt. 1'],
  ])
    assert.notEqual(titleKey(a), titleKey(b), `${a} / ${b}`)
  // Words that only start like one are left as they are.
  assert.equal(titleKey('Part of Me'), 'part of me')
  assert.equal(titleKey('Party'), 'party')
  assert.equal(titleKey('Pt. Cruiser'), 'pt cruiser')
  assert.equal(titleKey('Part Time Lover'), 'part time lover')
  assert.equal(titleKey('Apart 2'), 'apart 2')
})

test('a guest that both titles name is a guest', () => {
  const by = (title: string, artist = 'Main'): Track => ({ id: title, title, artist })
  const same = (a: string, b: string, artist?: string) =>
    sameTrack(by(a, artist), by(b, artist)) && sameTrack(by(b, artist), by(a, artist))
  assert.equal(same('Unholy (with Kim Petras)', 'Unholy (feat. Kim Petras)', 'Sam Smith'), true)
  assert.equal(same('Song (with Guest)', 'Song w/ Guest'), true)
  assert.equal(same('Song (with Guest)', 'Song (w/ Guest)'), true)
  assert.equal(same('Song (with Guest)', 'Song ft. Guest'), true)
  assert.equal(same('Song (with Guest) [Remix]', 'Song (feat. Guest Remix)'), true)
  // Named in one title only, and nowhere else: a person decides.
  assert.equal(same('Song (with Guest)', 'Song'), false)
  assert.equal(same('Song w/ Guest', 'Song'), false)
  assert.equal(same('Song (with Guest)', 'Song (feat. Other)'), false)
  assert.equal(same('Song (with Guest & Other)', 'Song (feat. Guest)'), false)
  // The version beside the credit still counts.
  assert.equal(same('Song (with Guest)', 'Song (feat. Guest Remix)'), false)
  assert.equal(same('Song (with Guest - Live)', 'Song (feat. Guest)'), false)
  // A pronoun or an arrangement after "with" is never a guest.
  assert.equal(same('Stay (With Me)', 'Stay (feat. Me)'), false)
  assert.equal(same('Stay (With Me)', 'Stay'), false)
  assert.equal(same('Song (with Strings)', 'Song (feat. Strings)'), false)
  // Kept as words, the short form reads like the long one.
  assert.equal(same('Stay (With Me)', 'Stay (w/ Me)'), true)
  assert.equal(same('Song (with Strings)', 'Song w/ Strings'), true)
  assert.equal(same('Song w/o You', 'Song with You'), false)
  assert.equal(same('Higher (With Arms Wide Open)', 'Higher'), false)
})

test('the sharp and flat of a key, and a plus that ends a word, are part of the title', () => {
  assert.notEqual(titleKey('C#'), titleKey('C'))
  assert.notEqual(titleKey('B♭'), titleKey('B'))
  assert.notEqual(titleKey('A+'), titleKey('A'))
  assert.notEqual(titleKey('Nocturne in C# Minor'), titleKey('Nocturne in C Minor'))
  assert.equal(titleKey('Nocturne in C# Minor'), titleKey('Nocturne in C♯ minor'))
  assert.equal(titleKey('Nocturne in C# Minor'), titleKey('Nocturne in C-Sharp Minor'))
  assert.equal(titleKey('Sonata in B♭'), titleKey('Sonata in B-flat'))
  // The letter b is not the flat sign, and "#" before a number is not a sharp.
  assert.notEqual(titleKey('Be'), titleKey('B♭'))
  assert.equal(titleKey('Song #9'), 'song 9')
  assert.equal(titleKey('Song A + Song B'), 'song a song b')
  // "×" joins two artists like "x".
  assert.deepEqual(artistSet('Kanye West × Kid Cudi'), ['kanye west', 'kid cudi'])
  assert.equal(sameArtist('Kanye West × Kid Cudi', 'Kanye West'), true)
})

// --- Round 8 ---------------------------------------------------------------------

test('a title on an art-track channel is never split into artist and song', async () => {
  const { youtubeTrack } = await import('../lib/bridge/providers.ts')
  const read = (title: string, channelTitle: string) => {
    const track = youtubeTrack({ id: 'v', snippet: { title, channelTitle } })
    return [track.artist, track.title]
  }
  // "Artist - Topic" is the channel the service makes for an artist's
  // releases. Its titles are track titles, so the dash is part of the title.
  for (const [title, channel] of [
    ['Blue Monday - 2011 Total Version', 'New Order - Topic'],
    ['Piano Sonata No. 14 - I. Adagio sostenuto', 'Ludwig van Beethoven - Topic'],
    ['Wait - The Whisper Song', 'Ying Yang Twins - Topic'],
    ['Song - Taylor’s Version', 'Taylor Swift - Topic'],
    ['Song - Part Two', 'Artist - Topic'],
    ['Song - feat. Guest', 'Artist - Topic'],
    ['Song - 7" Version', 'Artist - Topic'],
    ['Song - From the Vault', 'Artist - Topic'],
    // A song named after the band: the left part is the title, not the artist.
    ['Bad Company - 2015 Remaster', 'Bad Company - Topic'],
    ['Artist - Unplugged', 'Artist - Topic'],
  ])
    assert.deepEqual(read(title, channel), [channel.replace(' - Topic', ''), title], title)
  // The uploader's own channel is still read as before.
  assert.deepEqual(read('New Order - Blue Monday', 'New Order'), ['New Order', 'Blue Monday'])
  assert.deepEqual(read('Artist - Unplugged', 'Artist'), ['Artist', 'Unplugged'])
})

test('the channel is compared with the artist as the matcher compares names', async () => {
  const { youtubeTrack } = await import('../lib/bridge/providers.ts')
  const read = (title: string, channelTitle: string) => {
    const track = youtubeTrack({ id: 'v', snippet: { title, channelTitle } })
    return [track.artist, track.title]
  }
  // The right-hand part reads like a version note, so only the channel says
  // that the left-hand part is the artist.
  for (const [title, channel, artist, song] of [
    ['Beyoncé - Live', 'beyonceVEVO', 'Beyoncé', 'Live'],
    ['P!nk - Remix', 'PinkVEVO', 'P!nk', 'Remix'],
    ['Ke$ha - Acoustic', 'KeshaVEVO', 'Ke$ha', 'Acoustic'],
    ['Sigur Rós - Live', 'Sigur Ros Official', 'Sigur Rós', 'Live'],
    ['AC/DC - Live', 'acdcVEVO', 'AC/DC', 'Live'],
    ['Guns N’ Roses - Live', 'GunsNRosesVEVO', 'Guns N’ Roses', 'Live'],
  ])
    assert.deepEqual(read(title, channel), [artist, song], title)
  // Another name stays another name, and nothing matches an empty one.
  assert.deepEqual(read('Beyond - Live', 'beyonceVEVO'), ['beyonceVEVO', 'Beyond - Live'])
  assert.deepEqual(read('A - Live', 'A Official Official'), ['A Official Official', 'A - Live'])
  assert.deepEqual(read('!!! - Live', '???'), ['???', '!!! - Live'])
  // A name of punctuation alone has no letters to compare: it is the same
  // name only when it is written the same.
  for (const name of ['!!!', '$', '!'])
    assert.deepEqual(read(`${name} - Live`, name), [name, 'Live'], name)
  assert.deepEqual(read('!!! - Live', ' !!! '), ['!!!', 'Live'])
  assert.deepEqual(read('! - Live', '!!!'), ['!!!', '! - Live'])
  assert.deepEqual(read('!!! - Live', ''), ['', '!!! - Live'])
})

test('"Part" and "Pt" are a part number only where nothing else can be meant', () => {
  // Glued to letters, they are a word.
  for (const title of ['PTX', 'Parti', 'Je suis parti', 'Partx', 'Ptv', 'Partone'])
    assert.equal(titleKey(title), title.toLowerCase(), title)
  assert.notEqual(titleKey('PTX'), titleKey('Part 10'))
  assert.equal(isVersionNote('parti'), false)
  assert.equal(isVersionNote('Part II'), true)
  assert.equal(isVersionNote('Pt.II'), true)
  // Digits may be glued; a dot is enough before letters.
  for (const [a, b] of [
    ['Song Pt2', 'Song Part 2'],
    ['Song Part2', 'Song Pt. 2'],
    ['Song Pt.II', 'Song Part 2'],
    ['Song PT II', 'Song Part 2'],
    ['Part VI', 'Part Vi'],
    ['Part Three: The End', 'Pt. 3: The End'],
    ['Song (Pt. II) [Remastered]', 'Song Part Two'],
    ['Tubular Bells, Pt. I', 'Tubular Bells (Part One)'],
    // "Pt." opens a subtitle, so the number is one although words follow.
    ['Song, Pt. I Live', 'Song, Pt. 1 Live'],
  ])
    assert.equal(titleKey(a), titleKey(b), `${a} / ${b}`)
  // A sentence stays a sentence: the number is not rewritten when words follow.
  for (const [a, b] of [
    ['Part I Believe', 'Part 1 Believe'],
    ['The Part I Play', 'The Part 1 Play'],
    ['Best Part I Ever Had', 'Best Part 1 Ever Had'],
    ['My Part One Love', 'My Part 1 Love'],
    ['Tear Me A Part One Day', 'Tear Me A Part 1 Day'],
    ['The Best Part V Mix', 'The Best Part 5 Mix'],
    ['Part X-Ray', 'Part 10-Ray'],
    ['Song Part I', 'Song Part I’m'],
  ])
    assert.notEqual(titleKey(a), titleKey(b), `${a} / ${b}`)
})

test('every plus of a run is part of the title', () => {
  assert.notEqual(titleKey('C++'), titleKey('C'))
  assert.notEqual(titleKey('C++'), titleKey('C+'))
  assert.notEqual(titleKey('A++'), titleKey('A+'))
  assert.equal(titleKey('C++'), 'c plus plus')
  assert.equal(titleKey('A+'), titleKey('A Plus'))
  assert.equal(titleKey('Me + You'), titleKey('Me You'))
})

test('a live note in another language, or with a year or a place, is a version like "Live"', async () => {
  const { sameTrack } = await import('../lib/bridge/matching.ts')
  const { youtubeTrack } = await import('../lib/bridge/providers.ts')
  const song = (title: string) => ({ id: title, title, artist: 'Ana', duration: 200 })
  for (const note of [
    'En Vivo',
    'En Directo',
    'En Concierto',
    'Ao Vivo',
    'Dal Vivo',
    'En Direct',
    'En Concert',
    'En Vivo en Madrid',
    'Ao Vivo em São Paulo',
    'Ao Vivo do Rio',
    'Dal Vivo all’Arena di Verona',
    'Dal Vivo alla Scala',
    'En Concert aux Francofolies',
    'En Direct du Zénith',
    'Live 1999',
    'En Vivo 2019',
  ]) {
    for (const title of [
      `Canción (${note})`,
      `Canción - ${note}`,
      `Canción feat. Luis ${note}`,
      `Canción (feat. Luis ${note})`,
    ])
      assert.equal(sameTrack(song('Canción'), song(title)), false, title)
    // On the artist's own channel the dash sets off the note, not a song's name.
    const video = youtubeTrack({
      id: 'v',
      snippet: { title: `Canción - ${note}`, channelTitle: 'Ana' },
    })
    assert.deepEqual([video.artist, video.title], ['Ana', `Canción - ${note}`])
  }
  assert.equal(sameTrack(song('Canción (En Vivo)'), song('Canción - En Vivo')), true)
  for (const title of [
    'Canción (feat. Luis Live Video)',
    'Canción (feat. Luis Live HD)',
    'Canción (feat. Luis Remix 2019)',
    'Canción (feat. Luis Live Performance)',
    'Canción (feat. Luis Live, 1999)',
    'Canción (feat. Luis Live ’99)',
    'Canción (feat. Luis Live @ Wembley)',
    'Canción (feat. Luis Live en Paris)',
    'Canción (feat. Luis Remix by Bob)',
    'Canción (feat. Luis Live HD Remastered)',
    'Canción (feat. Luis Live 4K 1999)',
    'Canción (feat. Luis cover by Bob)',
    'Canción (feat. Luis Live à Paris)',
    'Canción (feat. Luis Live au Zénith)',
    'Canción (feat. Luis Live sur Seine)',
    'Canción (feat. Luis Live nel Parco)',
    'Canción (feat. Luis Live Performance at Wembley)',
    'Canción (feat. Luis Live Session at Maida Vale)',
    'Canción (feat. Luis Acoustic at Abbey Road)',
    'Canción (feat. Luis Unplugged in New York)',
    'Canción (feat. Luis Live Recording)',
    'Canción (feat. Luis Live Tour 2019)',
    'Canción (feat. Luis Live/Acoustic)',
    'Canción (feat. Luis Live 1998-1999)',
    'Canción (feat. Luis Live - Remastered)',
    'Canción (feat. Luis Remix 2019 by Bob)',
    'Canción (prod. Luis Live - Remastered)',
    'Canción feat. Luis Live à Paris',
    'Canción feat. Luis Live Recording',
  ])
    assert.equal(sameTrack(song('Canción'), song(title)), false, title)
  for (const note of ['Live à Paris', 'Live Performance at Wembley', 'Live Recording', 'Live Tour'])
    assert.equal(isVersionNote(note), true, note)
  for (const name of ['Piano in the Dark', 'Mix in Motion', 'Cover from Heaven'])
    assert.equal(isVersionNote(name), false, name)
  // The name of a song that starts with the phrase is a name.
  const named = youtubeTrack({
    id: 'v',
    snippet: { title: 'Matheus & Kauan - Ao Vivo e a Cores', channelTitle: 'Uploader' },
  })
  assert.deepEqual([named.artist, named.title], ['Matheus & Kauan', 'Ao Vivo e a Cores'])
})

test('names keep their words beside the version notes', () => {
  const song = (title: string) => ({ id: title, title, artist: 'Ana', duration: 200 })
  for (const guest of ['Stand by Me', 'Little Mix', 'Performance Crew', 'Remy ’99 Boys', 'Liv en'])
    assert.equal(sameTrack(song('Song'), song(`Song (feat. ${guest})`)), true, guest)
})

test('a description with an endless run of spaces does not hold up the server', async () => {
  const { parseArtTrack } = await import('../lib/bridge/providers.ts')
  const spaces = ' '.repeat(5000)
  const started = performance.now()
  const parsed = parseArtTrack(
    `Provided to YouTube by X\n\nHello${spaces}· A${spaces}B${spaces}\n\nAlbum${spaces}\n`,
  )
  assert.ok((parsed?.artist.length ?? 0) < 400)
  const long = 'word '.repeat(2000)
  const capped = parseArtTrack(`Provided to YouTube by X\n\n${long}· ${long}\n\n${long}\n`)
  for (const part of [capped?.title, capped?.artist, capped?.album])
    assert.ok(part && part.length <= 300, `${part?.length}`)
  assert.equal(sameArtist(`A${spaces}B`, 'A B'), true)
  assert.equal(sameArtist(`A${spaces}B`, 'Someone'), false)
  // Without the clean-up this takes seconds.
  assert.ok(performance.now() - started < 500)
})

test('a title of repeated version words is read in no time', () => {
  const words =
    `live|en vivo|remix|re-edit|a cappella|session|pt. 2|pt. ii|pt.ii|part ii|take 2|take ii|8d|8d audio|audio|bass boosted|boosted|sped up|official|official video|music video|lyric video|lyrics|video|hd|4k|1999|'99|performance|recording|tour|remastered|at|by|in|@`.split(
      '|',
    )
  const track = (title: string) => ({ id: title, title, artist: 'Ana', duration: 200 })
  const plain = track('Song')
  // Longer step by step, so a pattern that takes twice as long for each word
  // fails here and does not run for hours.
  for (let length = 60; length <= 300; length += 40)
    for (const a of words)
      for (const b of words)
        for (const [open, close] of [
          [' feat. x ', ''],
          [' (feat. x ', 'z)'],
          [' (with x ', 'z)'],
          [' - ', 'z'],
        ]) {
          const title = `S${open}${`${a} ${b} `.repeat(150)}`.slice(0, length) + close
          const started = performance.now()
          sameTrack(plain, track(title))
          isVersionNote(title.slice(4))
          const took = performance.now() - started
          assert.ok(took < 250, `${took} ms: ${title}`)
        }
})

test('a version word at the end of a credit counts with any sign before or after it', () => {
  for (const [credit, tail] of [
    ['Guest Live!', 'live'],
    ['Guest Live: 1999', 'live 1999'],
    ['Guest/Live', 'live'],
    ['Guest / Live', 'live'],
    ['Guest Remix 2', 'remix 2'],
  ]) {
    assert.equal(titleKey(`Song (feat. ${credit})`), `song ${tail}`, credit)
    assert.equal(titleKey(`Song feat. ${credit}`), `song ${tail}`, credit)
  }
  for (const guest of ['Wham!', 'AC/DC', 'Blink 182', 'Take 6', 'DJ 20', 'Little Mix'])
    assert.equal(titleKey(`Song (feat. ${guest})`), 'song', guest)
})
