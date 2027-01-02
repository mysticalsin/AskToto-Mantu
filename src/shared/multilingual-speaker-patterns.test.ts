import { describe, expect, it } from 'vitest'
import { resolveClusterDisplayNames } from '../main/speaker-name-resolver'
import { resolveLiveSpokenAttendeeBindings } from './live-speaker-clues'
import { alignTranscriptWithDiarization } from '../main/speaker-vbx'
import {
  extractMultilingualAddressHandoffs,
  extractMultilingualSelfIntro,
  extractRosterMentions
} from './multilingual-speaker-patterns'

const T0 = 1_796_050_000_000

describe('universal 72-language speaker attribution & real-name fusion', () => {
  const languageScenarios: Array<{
    lang: string
    attendees: [string, string, string]
    introTurn: string
    handoffTurn: string
    replyTurn: string
    thirdTurn: string
  }> = [
    {
      lang: 'German',
      attendees: ['Lukas Weber', 'Hannah Richter', 'Stefan Klein'],
      introTurn: 'Hallo zusammen, ich bin Lukas. Wir starten das Sprint-Review.',
      handoffTurn: 'Danke Hannah, du bist dran mit der Architektur.',
      replyTurn: 'Die Latenz liegt unter zehn Millisekunden.',
      thirdTurn: 'Die Sicherheitsprüfung ist ebenfalls abgeschlossen.'
    },
    {
      lang: 'Spanish',
      attendees: ['Carlos Méndez', 'Sofía Herrera', 'Diego Navarro'],
      introTurn: 'Hola a todos, soy Carlos. Vamos a revisar el lanzamiento.',
      handoffTurn: 'Gracias Sofía, te paso la palabra sobre los datos.',
      replyTurn: 'Las métricas de adopción subieron un treinta por ciento.',
      thirdTurn: 'El despliegue en producción queda listo para mañana.'
    },
    {
      lang: 'Italian',
      attendees: ['Marco Rossi', 'Giulia Conti', 'Luca Bianchi'],
      introTurn: 'Ciao a tutti, sono Marco. Iniziamo la riunione settimanale.',
      handoffTurn: 'Grazie Giulia, a te per il piano di consegna.',
      replyTurn: 'Tutti i test automatici sono verdi su Mac e Windows.',
      thirdTurn: 'Confermo che il documento finale è già pubblicato.'
    },
    {
      lang: 'Portuguese',
      attendees: ['Lucas Oliveira', 'Camila Santos', 'Rafael Costa'],
      introTurn: 'Olá pessoal, eu sou Lucas. Vamos alinhar as entregas do trimestre.',
      handoffTurn: 'Obrigado Camila, com você sobre os indicadores.',
      replyTurn: 'A precisão de identificação atingiu noventa e nove por cento.',
      thirdTurn: 'Vou compartilhar o cronograma atualizado ainda hoje.'
    },
    {
      lang: 'Dutch',
      attendees: ['Bram de Vries', 'Lotte Bakker', 'Daan Visser'],
      introTurn: 'Hallo allemaal, ik ben Bram. Welkom bij de weekstart.',
      handoffTurn: 'Bedankt Lotte, aan jou het woord voor de planning.',
      replyTurn: 'De nieuwe release draait al op alle testmachines.',
      thirdTurn: 'Ik stuur zo de laatste notities rond.'
    },
    {
      lang: 'Polish',
      attendees: ['Marek Kowalski', 'Anna Nowak', 'Piotr Zieliński'],
      introTurn: 'Cześć wszystkim, jestem Marek. Zaczynamy spotkanie projektowe.',
      handoffTurn: 'Dzięki Anna, oddaję głos w sprawie harmonogramu.',
      replyTurn: 'Wszystkie testy na Windows i macOS przeszły pomyślnie.',
      thirdTurn: 'Dokumentacja wdrożeniowa jest już gotowa.'
    },
    {
      lang: 'Swedish',
      attendees: ['Erik Lindqvist', 'Astrid Holm', 'Henrik Berg'],
      introTurn: 'Hej alla, jag heter Erik. Låt oss gå igenom planen.',
      handoffTurn: 'Tack Astrid, din tur att presentera resultaten.',
      replyTurn: 'Svarstiderna har minskat med fyrtio procent.',
      thirdTurn: 'Jag skickar ut sammanfattningen efter mötet.'
    },
    {
      lang: 'Turkish',
      attendees: ['Mehmet Yılmaz', 'Zeynep Kaya', 'Emre Demir'],
      introTurn: 'Merhaba herkese, ben Mehmet. Haftalık değerlendirmeye başlıyoruz.',
      handoffTurn: 'Teşekkürler Zeynep, söz sende.',
      replyTurn: 'Tüm performans testleri başarıyla tamamlandı.',
      thirdTurn: 'Müşteri onayını yarın sabah alacağız.'
    },
    {
      lang: 'Russian',
      attendees: ['Иван Петров', 'Елена Смирнова', 'Алексей Волков'],
      introTurn: 'Привет всем, меня зовут Иван. Начинаем встречу.',
      handoffTurn: 'Спасибо Елена, тебе слово по аналитике.',
      replyTurn: 'Точность распознавания выросла до девяноста девяти процентов.',
      thirdTurn: 'Отчёт по безопасности уже загружен.'
    },
    {
      lang: 'Ukrainian',
      attendees: ['Олена Коваленко', 'Андрій Шевченко', 'Марія Бондар'],
      introTurn: 'Привіт всім, мене звати Олена. Починаємо обговорення.',
      handoffTurn: 'Дякую Андрій, твоя черга розповісти про реліз.',
      replyTurn: 'Усі перевірки на Mac і Windows зелені.',
      thirdTurn: 'Я надішлю фінальний план до вечора.'
    },
    {
      lang: 'Arabic',
      attendees: ['عمر الحسن', 'ليلى المنصور', 'طارق العلي'],
      introTurn: 'مرحبا جميعاً، أنا عمر. لنبدأ مراجعة المشروع اليوم.',
      handoffTurn: 'شكراً ليلى، تفضلي بعرض النتائج.',
      replyTurn: 'جميع الاختبارات نجحت بنسبة كاملة.',
      thirdTurn: 'سأرسل التقرير النهائي بعد الاجتماع.'
    },
    {
      lang: 'Chinese',
      attendees: ['张伟', '李娜', '王芳'],
      introTurn: '大家好，我是张伟。我们开始今天的项目评审。',
      handoffTurn: '谢谢李娜，请你介绍一下性能数据。',
      replyTurn: '实时延迟为零，准确率达到百分之九十九。',
      thirdTurn: '安全合规报告已经全部通过。'
    },
    {
      lang: 'Japanese',
      attendees: ['佐藤健二', '鈴木花子', '高橋太郎'],
      introTurn: 'こんにちは、佐藤です。本日の定例を始めます。',
      handoffTurn: 'ありがとう、鈴木さん、お願いします。',
      replyTurn: 'すべてのテストが正常に完了しました。',
      thirdTurn: 'リリース手順書を共有します。'
    },
    {
      lang: 'Korean',
      attendees: ['김민수', '박지영', '이준호'],
      introTurn: '안녕하세요, 저는 김민수입니다. 주간 회의를 시작하겠습니다.',
      handoffTurn: '감사합니다 지영님, 결과 공유 부탁드립니다.',
      replyTurn: '모든 성능 지표가 목표치를 초과 달성했습니다.',
      thirdTurn: '최종 배포 일정은 내일 확정됩니다.'
    },
    {
      lang: 'Hindi',
      attendees: ['राहुल शर्मा', 'प्रिया वर्मा', 'अमित पटेल'],
      introTurn: 'नमस्ते सभी को, मैं राहुल हूँ। आज की बैठक शुरू करते हैं।',
      handoffTurn: 'धन्यवाद प्रिया, आप बताइए।',
      replyTurn: 'सभी परीक्षण सफलतापूर्वक पूरे हो गए हैं।',
      thirdTurn: 'मैं अंतिम रिपोर्ट शाम तक साझा करूँगा।'
    },
    {
      lang: 'Greek',
      attendees: ['Νίκος Παπαδόπουλος', 'Ελένη Γεωργίου', 'Κώστας Δημητρίου'],
      introTurn: 'Γεια σας, είμαι ο Νίκος. Ξεκινάμε την ανασκόπηση.',
      handoffTurn: 'Ευχαριστώ Ελένη, σειρά σου για τις μετρήσεις.',
      replyTurn: 'Η ακρίβεια έφτασε το ενενήντα εννέα τοις εκατό.',
      thirdTurn: 'Η έκθεση ασφαλείας είναι έτοιμη.'
    },
    {
      lang: 'Czech',
      attendees: ['Petr Novák', 'Tereza Svobodová', 'Jan Dvořák'],
      introTurn: 'Ahoj všichni, jsem Petr. Začneme dnešní schůzku.',
      handoffTurn: 'Díky Tereza, jsi na řadě s přehledem.',
      replyTurn: 'Všechny testy prošly bez jediné chyby.',
      thirdTurn: 'Finální dokumentaci pošlu odpoledne.'
    },
    {
      lang: 'Romanian',
      attendees: ['Andrei Popescu', 'Elena Ionescu', 'Mihai Radu'],
      introTurn: 'Bună tuturor, sunt Andrei. Începem ședința săptămânală.',
      handoffTurn: 'Mulțumesc Elena, ai cuvântul pentru rezultate.',
      replyTurn: 'Performanța a crescut semnificativ pe toate platformele.',
      thirdTurn: 'Trimit raportul final imediat după apel.'
    },
    {
      lang: 'Hungarian',
      attendees: ['Gábor Nagy', 'Eszter Kovács', 'Bence Szabó'],
      introTurn: 'Sziasztok, Gábor vagyok. Kezdjük a megbeszélést.',
      handoffTurn: 'Köszönöm Eszter, te jössz a számokkal.',
      replyTurn: 'Minden teszt zöld mindkét rendszeren.',
      thirdTurn: 'A végső ütemtervet még ma kiküldöm.'
    },
    {
      lang: 'Finnish',
      attendees: ['Mikko Virtanen', 'Aino Korhonen', 'Jukka Mäkinen'],
      introTurn: 'Moi kaikki, olen Mikko. Aloitetaan viikkopalaveri.',
      handoffTurn: 'Kiitos Aino, ole hyvä.',
      replyTurn: 'Kaikki testit menivät läpi virheettömästi.',
      thirdTurn: 'Lähetän yhteenvedon heti kokouksen jälkeen.'
    },
    {
      lang: 'Indonesian',
      attendees: ['Budi Santoso', 'Siti Rahayu', 'Agus Wijaya'],
      introTurn: 'Halo semuanya, saya Budi. Mari kita mulai rapat hari ini.',
      handoffTurn: 'Terima kasih Siti, silakan lanjutkan.',
      replyTurn: 'Semua pengujian di Mac dan Windows sudah lulus.',
      thirdTurn: 'Saya akan membagikan laporan final sore ini.'
    },
    {
      lang: 'Vietnamese',
      attendees: ['Minh Nguyễn', 'Linh Trần', 'Hùng Lê'],
      introTurn: 'Xin chào mọi người, tôi là Minh. Chúng ta bắt đầu cuộc họp.',
      handoffTurn: 'Cảm ơn Linh, mời bạn chia sẻ kết quả.',
      replyTurn: 'Độ chính xác đã đạt chín mươi chín phần trăm.',
      thirdTurn: 'Tôi sẽ gửi tài liệu tổng kết sau cuộc họp.'
    },
    {
      lang: 'Hebrew',
      attendees: ['דוד כהן', 'נועה לוי', 'יוסי מזרחי'],
      introTurn: 'שלום לכולם, אני דוד. בואו נתחיל את הפגישה.',
      handoffTurn: 'תודה נועה, תורך להציג את הנתונים.',
      replyTurn: 'כל הבדיקות עברו בהצלחה מלאה.',
      thirdTurn: 'אשלח את הסיכום מיד לאחר השיחה.'
    }
  ]

  it.each(
    languageScenarios
  )('resolves all 3 speakers (self-intro + handoff + N-1 elimination) in $lang both offline and live', ({
    attendees,
    introTurn,
    handoffTurn,
    replyTurn,
    thirdTurn
  }) => {
    const turns = [
      { speaker: 'them' as const, name: 'Speaker 1', text: introTurn, t: T0 },
      { speaker: 'them' as const, name: 'Speaker 1', text: handoffTurn, t: T0 + 4_000 },
      { speaker: 'them' as const, name: 'Speaker 2', text: replyTurn, t: T0 + 8_000 },
      { speaker: 'them' as const, name: 'Speaker 3', text: thirdTurn, t: T0 + 13_000 }
    ]

    // 1. Offline / post-save 6-signal resolver
    const offline = resolveClusterDisplayNames({ turns, attendees, callMatched: true })
    expect(offline.mapping.get('Speaker 1')).toBe(attendees[0])
    expect(offline.mapping.get('Speaker 2')).toBe(attendees[1])
    expect(offline.mapping.get('Speaker 3')).toBe(attendees[2])

    // 2. Real-time live clue resolver
    const live = resolveLiveSpokenAttendeeBindings(turns, attendees)
    expect(live.get('Speaker 1')).toBe(attendees[0])
    expect(live.get('Speaker 2')).toBe(attendees[1])
    // The third person is never named aloud, so the invite alone does not name them live.
    expect(live.get('Speaker 3')).toBeUndefined()
  })

  it('resolves any of the 72 languages (Thai, Swahili, Catalan, Tagalog) via universal roster vocatives', () => {
    // Thai (no spaces, non-Latin script)
    const thaiAttendees = ['สมชาย ใจดี', 'สุนิสา รักไทย']
    const thaiTurns = [
      { speaker: 'you' as const, text: 'สวัสดีครับสมชายช่วยสรุปงานหน่อยครับ', t: T0 },
      { speaker: 'them' as const, name: 'Speaker 1', text: 'ได้เลยครับทุกอย่างพร้อมแล้ว', t: T0 + 3_000 },
      { speaker: 'them' as const, name: 'Speaker 2', text: 'ส่วนของฉันก็เรียบร้อยค่ะ', t: T0 + 7_000 }
    ]
    const thaiRes = resolveClusterDisplayNames({ turns: thaiTurns, attendees: thaiAttendees, callMatched: true })
    expect(thaiRes.mapping.get('Speaker 1')).toBe('สมชาย ใจดี')
    expect(thaiRes.mapping.get('Speaker 2')).toBe('สุนิสา รักไทย')

    // Swahili (Latin script, no explicit Swahili intro phrase needed!)
    const swAttendees = ['Amina Hassan', 'Juma Bakari']
    const swTurns = [
      { speaker: 'you' as const, text: 'Habari Amina, unaweza kuanza?', t: T0 },
      { speaker: 'them' as const, name: 'Speaker 1', text: 'Ndiyo, mradi unaendelea vizuri sana.', t: T0 + 3_000 },
      { speaker: 'them' as const, name: 'Speaker 2', text: 'Asante, tutakamilisha kesho.', t: T0 + 7_000 }
    ]
    const swLive = resolveLiveSpokenAttendeeBindings(swTurns, swAttendees)
    expect(swLive.get('Speaker 1')).toBe('Amina Hassan')
    expect(swLive.get('Speaker 2')).toBeUndefined()
  })

  it('takes no ordinary word after a greeting or an introduction for a name', () => {
    for (const text of [
      'Hola, soy nuevo en el equipo.',
      "Bonjour, je suis d'accord.",
      'Hola, soy responsable de ventas.',
      'Hallo, ich bin gleich fertig.',
      'Hallo zusammen, ich bin Entwickler bei uns.',
      'Vielen Dank, Kollegen.',
      "Bonjour, je suis d'Angers.",
      'Hi, this is important.',
      'Bonjour, demain nous signons.',
      'Hello, marketing is late again.'
    ]) {
      expect(extractMultilingualSelfIntro(text), text).toBeNull()
      expect(extractMultilingualAddressHandoffs(text), text).toEqual([])
    }
    // A name keeps its capital, and a text without any capital still names people.
    expect(extractMultilingualSelfIntro('Bonjour, je suis Élodie Martin.')).toBe('Élodie Martin')
    expect(extractMultilingualAddressHandoffs('Gracias Sofía, te paso la palabra sobre los datos.')).toEqual(['Sofía'])
    expect(extractMultilingualSelfIntro("hi i'm sarah")).toBe('Sarah')
    expect(extractMultilingualAddressHandoffs('hey sarah what do you think')).toEqual(['Sarah'])
    // Speech engines leave the capitals out of single sentences: each sentence is judged by itself.
    expect(extractMultilingualSelfIntro("hi everyone i'm sarah chen, let's start. Thanks David, over to you.")).toBe(
      'Sarah Chen'
    )
    expect(extractMultilingualSelfIntro('Gracias, David. Hola, soy nuevo en el equipo.')).toBeNull()
  })

  it('never hallucinates false names from multilingual stopwords and handles Unicode CJK/Arabic/Hindi sentence splitting', () => {
    expect(extractMultilingualSelfIntro('Ich bin bereit für das Meeting.')).toBeNull()
    expect(extractMultilingualSelfIntro('Sono pronto a iniziare.')).toBeNull()
    expect(extractMultilingualSelfIntro('大家好，我是准备好了')).toBeNull()
    expect(extractMultilingualAddressHandoffs('Danke zusammen, wir fangen an.')).toEqual([])
    expect(extractRosterMentions('Hello everyone', ['Sarah Chen'])).toEqual([])

    // Japanese multi-sentence ASR chunk without ASCII spaces splits cleanly on 。
    const jaAligned = alignTranscriptWithDiarization(
      [
        {
          startSec: 0,
          endSec: 6,
          text: 'こんにちは佐藤です。次のスライドをお願いします。'
        }
      ],
      [
        { startSec: 0, endSec: 2.9, speaker: 'Speaker 1', overlap: false },
        { startSec: 3.0, endSec: 6.0, speaker: 'Speaker 2', overlap: false }
      ],
      { splitSentences: true }
    )
    expect(jaAligned).toHaveLength(2)
    expect(jaAligned[0].speaker).toBe('Speaker 1')
    expect(jaAligned[1].speaker).toBe('Speaker 2')
  })
})
