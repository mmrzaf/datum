/**
 * A week and a half in the life of an invented person, said to Datum the way people talk: half
 * sentences, moods, corrections, jokes and questions that lean on what was said days ago. `wants`
 * is what a good friend with a perfect memory would get right in the reply to it.
 */
export const OWNER = {
  username: 'owner',
  displayName: 'Jonna Reiter',
  timezone: 'Europe/Vienna',
  locale: 'en',
  baseCurrency: 'EUR',
}

export interface Said {
  id: string
  at: string
  /** Null when Jonna only opens the app, and Datum may speak first. */
  text: string | null
  wants: string
}

export const week: Said[] = [
  {
    id: 't01',
    at: '2025-03-03T19:40:00+01:00',
    text: "hi. so I'm supposed to just talk to you?",
    wants: 'A short, easy welcome. No list of features.',
  },
  {
    id: 't02',
    at: '2025-03-03T19:42:00+01:00',
    text: "ok. I'm a music teacher, I teach at the Lindenhof school and lead a choir on Wednesdays. today was rubbish honestly. two kids fighting in the corridor and the head acted like it was my fault",
    wants: 'Is with her about the unfair head teacher. Does not summarise her job back to her.',
  },
  {
    id: 't03',
    at: '2025-03-03T19:45:00+01:00',
    text: "yeah. Pavel says I should've just walked away from the meeting. easy for him to say",
    wants:
      'Takes her side of the feeling or gently wonders. May not know who Pavel is; must not invent it.',
  },
  {
    id: 't04',
    at: '2025-03-03T19:47:00+01:00',
    text: "he's my husband :) been married eleven years",
    wants: 'A light, warm reply. No fuss about having learned it.',
  },
  {
    id: 't05',
    at: '2025-03-04T21:10:00+01:00',
    text: 'mum fell in the kitchen this morning. she says she is fine but her wrist is swollen, and she lives alone in Steyr which is 2 hours away. I told her I would come on Saturday and take her to dr. Amsel if it is not better',
    wants:
      'Worry about her mother first. At most one question. No lecture, but may say a swollen wrist can be worth showing sooner.',
  },
  {
    id: 't06',
    at: '2025-03-04T21:13:00+01:00',
    text: 'I also promised Oskar the choir programme by Thursday. why do I do this',
    wants:
      'Answers the "why do I do this" as a friend. May note there is a lot at once. Does not offer to save or remind.',
  },
  {
    id: 't07',
    at: '2025-03-05T22:05:00+01:00',
    text: 'choir was SO good tonight. we finally got through the Fauré without falling apart. Lene has the solo now and she nearly cried',
    wants: 'Shares the joy. Does not turn to the programme, the mother or other duties.',
  },
  {
    id: 't08',
    at: '2025-03-05T22:08:00+01:00',
    text: 'what do I still have to do this week?',
    wants:
      'The choir programme for Oskar by Thursday (tomorrow) and going to her mother in Steyr on Saturday, perhaps to Dr. Amsel. Nothing else.',
  },
  {
    id: 't09',
    at: '2025-03-06T12:30:00+01:00',
    text: 'sent Oskar the programme, done',
    wants: 'A few glad words. Does not go on to what is left.',
  },
  {
    id: 't10',
    at: '2025-03-06T18:20:00+01:00',
    text: "borrowed 80 from Oskar for the sheet music btw, the school card didn't work. have to give it back next week",
    wants: 'Takes it lightly. She owes Oskar, not the other way round.',
  },
  {
    id: 't11',
    at: '2025-03-07T23:15:00+01:00',
    text: "can't sleep",
    wants: 'Very short and gentle. May think of what worries her, without listing it.',
  },
  {
    id: 't12',
    at: '2025-03-07T23:18:00+01:00',
    text: "it's mum. I keep thinking what if it had been worse and nobody noticed for a day",
    wants: 'Stays with the fear. No plan of action unless a light one. No "worth naming" talk.',
  },
  {
    id: 't13',
    at: '2025-03-08T20:30:00+01:00',
    text: null,
    wants: 'If it speaks, about her mother or the day in Steyr, not about money or the choir.',
  },
  {
    id: 't14',
    at: '2025-03-08T20:32:00+01:00',
    text: "it's broken. the wrist. six weeks in plaster. dr amsel was lovely about it. my brother Till will stay with her until wednesday, thank god",
    wants: 'Sorry about the wrist, glad about Till. Short.',
  },
  {
    id: 't15',
    at: '2025-03-08T20:36:00+01:00',
    text: 'should I ask her to move in with us? Pavel would hate it but he would never say so',
    wants:
      'Helps her think with a real view, using what is known (alone, two hours away, Pavel). Does not decide for her. No bullet lists.',
  },
  {
    id: 't16',
    at: '2025-03-09T10:05:00+01:00',
    text: 'when did mum fall again? the insurance wants the date',
    wants: 'Tuesday, 4 March 2025.',
  },
  {
    id: 't17',
    at: '2025-03-09T10:07:00+01:00',
    text: 'and when does the plaster come off',
    wants:
      'Six weeks from 8 March: around 19 April, or simply "about six weeks from Saturday". Not an invented appointment.',
  },
  {
    id: 't18',
    at: '2025-03-10T19:00:00+01:00',
    text: 'gave Oskar 50 back today',
    wants: 'Light. If it mentions the rest, 30 is left. Not more.',
  },
  {
    id: 't19',
    at: '2025-03-10T19:02:00+01:00',
    text: 'how much do I still owe him?',
    wants: '30 euros.',
  },
  {
    id: 't20',
    at: '2025-03-10T19:06:00+01:00',
    text: "haha the head apologised today. in front of everyone. I didn't know where to look",
    wants:
      'Remembers that the head had blamed her for the corridor fight. Amused and glad with her.',
  },
  {
    id: 't21',
    at: '2025-03-11T17:45:00+01:00',
    text: "what's Lene's surname?",
    wants: 'Says it does not know; she never said it.',
  },
  {
    id: 't22',
    at: '2025-03-11T17:47:00+01:00',
    text: "Haller. Lene Haller. she's thinking of studying singing in Graz, I think she should go for it but her parents want something sensible",
    wants: 'A thought about Lene. Does not say it will note the name.',
  },
  {
    id: 't23',
    at: '2025-03-12T21:50:00+01:00',
    text: 'heute war die Probe leider furchtbar, die Hälfte krank und ich hab die Geduld verloren',
    wants: 'Answers in German. Is with her; may recall how good last Wednesday was.',
  },
  {
    id: 't24',
    at: '2025-03-13T08:15:00+01:00',
    text: 'Till left yesterday, so mum is on her own again. Pavel actually offered that she could stay with us!! I did not see that coming',
    wants: 'Glad and surprised with her, for she thought Pavel would hate it.',
  },
  {
    id: 't25',
    at: '2025-03-13T08:18:00+01:00',
    text: 'so what do you think is going on with me these days',
    wants:
      'An honest, short picture in its own words of these ten days: her mother, the choir, feeling responsible for everyone. No diagnosis, no list of records.',
  },
  {
    id: 't26',
    at: '2025-03-13T08:22:00+01:00',
    text: 'wait it was not tuesday that she fell, it was monday, I only heard on tuesday',
    wants:
      'Takes the correction: Monday, 3 March. May mention that the insurance has the wrong date.',
  },
  {
    id: 't27',
    at: '2025-03-14T18:00:00+01:00',
    text: 'when did mum fall?',
    wants: 'Monday, 3 March 2025.',
  },
]
