import { test } from 'node:test'
import assert from 'node:assert/strict'
import { eraIssues, kindsOf } from '../lib/bridge/era.ts'
import { artistSet, sameArtist, sameTrack, titleKey } from '../lib/bridge/matching.ts'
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
    'Song (with Justin Bieber)',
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
    assert.equal(titleKey(title), key, title)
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
    // A producer and a guest are credits.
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
    // After "with" it may be a name or not ("with Live Drums"), so any
    // other version word keeps the bracket and a person decides.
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
  for (const [listed, plain, same] of rows)
    assert.equal(titleKey(listed) === titleKey(plain), same, `${listed} / ${plain}`)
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
