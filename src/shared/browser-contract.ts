/*
 * The in-app browser's contract, in one module.
 *
 * Two halves live here. The HTTP half is what Electron main serves on
 * 127.0.0.1 for anton's browser tool (anton/core/browser/client.py reads the
 * answers into anton/core/browser/models.py). anton owns that contract and its
 * JSON fixtures; src/main/__fixtures__/browser-contract keeps copies, and
 * browser-contract.test.ts parses every one through the guards below. The
 * browser router's pod serves the same routes on the web, so a change here is
 * a change in three places. The IPC half is what main and the browser pane in
 * the renderer send each other.
 *
 * Request bodies are checked by hand-written guards because the app has no
 * schema library. Each guard returns a tagged result, so a caller always knows
 * which refusal it got.
 */

/** GET /healthz's `api`. Bumped with any shape change. */
export const BROWSER_HOST_API = 2;

/** A task's session id and a project key. anton's BrowserConfig and the renderer's
    Browser step use the same pattern. */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const PROJECT_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** The address main registers with the local server, and the launch key's form
    (32 random bytes in base64url). cowork-server's PUT
    /api/v1/runtime-credential/browser and anton's in-app BrowserConfig accept
    exactly these. */
export const BRIDGE_URL_PATTERN = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;
export const BRIDGE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function bridgeUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

/** The oldest Electron major that may host the in-app browser. The browser
    holds the person's sign-ins, so it runs only on a Chromium that still gets
    security fixes. Raise it as Electron majors leave support; never lower it. */
export const MIN_IN_APP_BROWSER_ELECTRON_MAJOR = 44;

/** Whether a shell on this Electron (`process.versions.electron`) may host
    the in-app browser. An unknown version may not. */
export function electronHostsInAppBrowser(version: string | undefined): boolean {
  const major = /^(\d+)\./.exec(version ?? '')?.[1];
  return major !== undefined && Number(major) >= MIN_IN_APP_BROWSER_ELECTRON_MAJOR;
}

/** A project keeps at most this many saved tabs, on the desktop and in the web
    pod alike (saved_tabs.json `limits.saved_tabs_per_project`). A new name past
    it is refused with 409 too_many_saved_tabs. */
export const MAX_SAVED_TABS_PER_PROJECT = 100;

/** Screenshots are scaled down to this width; `coords: "screenshot"` points
    scale back up by the same factor. The web pod uses the same width. */
export const MAX_SCREENSHOT_WIDTH = 1024;

/** A wait step's ceiling, and the hand-over reason's length cap: a longer
    reason gets 400, as on the web pod (anton cuts it at 300 before sending). */
export const MAX_WAIT_MS = 30_000;
export const MAX_CONTROL_REASON = 300;

/** How long anton's client waits for a call's answer (REQUEST_TIMEOUT_S in
    anton/core/browser/client.py); its first call to the app's host waits the
    same. Its timer starts before the host reads the call, so the host must
    answer a step well inside it. */
export const ANTON_REQUEST_TIMEOUT_MS = 45_000;

/** How long an agent step may run, past the wait a wait step asks for, before
    the host ends it with 409 page_blocked. A step still running then has met
    something that blocks the page, most often a dialog the person must
    answer. The budget is longer than a navigation's wait (NAVIGATION_WAIT_MS
    in src/main/browser-view.ts), so a slow load still answers 200. The budget
    plus the page read an include_page step adds (PAGE_READ_TIMEOUT_MS in
    src/main/browser-page-script.ts) ends inside ANTON_REQUEST_TIMEOUT_MS, so
    page_blocked reaches anton, which tells the agent a dialog may be open,
    before anton stops waiting. A type step's keyed typing is sized to end
    inside the budget (KEYED_CHARS in src/main/browser-input.ts). */
export const STEP_TIMEOUT_MS = 33_000;

/** A step settles before it answers (ElectronTab.act in
    src/main/browser-view.ts). One that started a main-frame request or a
    navigation, or changed the page in place, waits until those requests are
    done, nothing shown is marked aria-busy and the page has shown no change
    for SETTLE_QUIET_MS, at most SETTLE_MAX_MS, and always inside
    STEP_TIMEOUT_MS; after an in-place change that started nothing it stops
    SETTLE_QUIET_MS past its first look, so a page that changes on its own (a
    ticker) doesn't hold every step to the cap. One that changed nothing and
    started neither answers SETTLE_QUIET_MS into its settle, unless the page
    shows something marked aria-busy, so a request it starts by then (a
    search box's suggestions) is waited for, as on the web pod. The web pod
    holds the same two numbers, and action.json's `limits` pins both. */
export const SETTLE_MAX_MS = 3_000;
export const SETTLE_QUIET_MS = 400;

/** A page read's child frames, as page.json's `limits` pins them; the web
    pod holds the same values. A read reads at most FRAMES_READ frames, each
    at least FRAME_MIN_READ_PX each way, and lists at most ELEMENTS_PER_FRAME
    of a frame's elements and TEXT_PER_FRAME characters of its text. */
export const FRAMES_READ = 5;
export const ELEMENTS_PER_FRAME = 50;
export const TEXT_PER_FRAME = 1_000;
export const FRAME_MIN_READ_PX = 32;
/** The bounds a page read tells a frame the person can't see by, as
    page.json's `limits` pins them (`frame_min_scale`, `faint_opacity`,
    `readable_spread`, `readable_blur_px`, `sample_grid`); the web pod holds
    the same values under the same names. A frame is unread when it is drawn
    at under FRAME_MIN_SCALE of its laid-out size either way; at
    FAINT_OPACITY or under, its own opacity and its filter's opacity()
    functions times each ancestor's; through filters, its own and its
    ancestors', that together leave under READABLE_SPREAD of a color
    channel's range or blur it by more than READABLE_BLUR_PX CSS pixels; or
    where a hit test finds it at no more than half of its sample points, one
    at random in each cell of a SAMPLE_GRID by SAMPLE_GRID grid over its
    part in view (the page's world, browser-page-script.ts, takes them in
    FrameReadRules). */
export const FRAME_MIN_SCALE = 0.5;
export const FAINT_OPACITY = 0.1;
export const READABLE_SPREAD = 0.5;
export const READABLE_BLUR_PX = 2;
export const SAMPLE_GRID = 5;
/** How long each of a page read's two frame phases may take, as page.json's
    `frames_phase_ms` pins it: the page's world starts no frame read past it
    from its first (browser-page-script.ts), and ElectronTab.read starts no
    look at a read frame past it from its first (browser-view.ts). A frame
    left for later is listed unread. */
export const FRAMES_PHASE_MS = 2_000;

/** Hosts whose frames hold a payment provider's card fields. A frame on one,
    or on a name under one, is never read and is blacked out of every
    screenshot, unless PAYMENT_FRAME_EXEMPT leaves it out. page.json's
    `limits` pins the list. */
export const PAYMENT_FRAME_HOSTS: readonly string[] = [
  'stripe.com', 'braintreegateway.com', 'braintree-api.com', 'adyen.com', 'checkout.com', 'squareup.com', 'squarecdn.com',
  'recurly.com', 'chargebee.com', 'spreedly.com', 'authorize.net', 'cybersource.com', 'worldpay.com', 'paddle.com',
  'paypal.com', 'shopifycs.com', 'shopifyinc.com', 'pay.google.com', 'mollie.com', 'razorpay.com', 'nmi.com', 'klarna.com',
];

/** The frames on a PAYMENT_FRAME_HOSTS host that the payment-host rule
    leaves out, as page.json's `payment_frame_exempt` pins it and the web
    pod holds it: Stripe's pricing table and buy button, which show a
    merchant's prices and a button and hold no card field, the m-outer
    metrics frame Stripe.js nests inside each, and PayPal's Pay Later
    message, which shows an offer's terms. It matches a frame address's
    origin and path, read case-sensitive, so a query never changes the
    answer, and Stripe's Elements frames (elements-inner-*), its Checkout,
    PayPal's buttons, card fields, checkout and Pay Later terms, and every
    other address there stay on a payment host. Such a frame is read, or
    left unread, as any other site's frame is (isPaymentAddress in
    src/main/browser-page-script.ts). */
export const PAYMENT_FRAME_EXEMPT = /^https:\/\/(js\.stripe\.com\/v3\/(pricing-table-app|buy-button-app|m-outer)-[0-9a-f]+\.html|www\.paypal\.com\/credit-presentment\/smart\/message)$/;

/** Identity providers' sign-in hosts: a frame on one, or on a name under
    one, is never read. page.json's `limits` pins the list. */
export const SIGN_IN_FRAME_HOSTS: readonly string[] = [
  'accounts.google.com', 'appleid.apple.com', 'login.microsoftonline.com', 'login.live.com', 'facebook.com',
];

/** The one rule both hosts hold for a field a page names for a payment
    card, as page.json's `limits` pins it (`card_field_name`,
    `card_field_exempt`, `card_field_join`, `card_field_exempt_name`,
    `card_field_article`, `card_field_apart`, `card_field_payment`,
    `card_field_word_breaks`, `card_field_attributes`,
    `card_field_skipped_types`, `card_field_exact_names`,
    `card_field_exact_exempt`), which the pod
    host holds too. It names only a field a person types a card's number
    or code in or picks it from: a
    select, an editor, or an input of any type but those
    CARD_FIELD_SKIPPED_TYPES lists, read ignoring case, so an input with no
    type, or one the browser doesn't know, is one, and a checkbox labeled
    "Save my card number for next time" or a radio labeled "Card number" is
    never card-named. Nor is a textarea, whose text is a message: a support
    form's or a chat's box that warns "Never share your full card number in
    chat." takes the person's words. The rule reads each value of a
    field's CARD_FIELD_ATTRIBUTES, a missing one as empty: its name, id,
    aria-label and placeholder attributes, then two texts page.json
    defines. `labels` is the text
    content of each label of the field (a label whose for attribute names
    its id, or one around it, as the field's labels property lists them),
    and `aria-labelledby` the text content of each element whose id that
    attribute names, found in the field's own document or shadow root, else
    in the page's document, which for a field inside a frame is that frame's
    document, as the frame's own world reads it. Each
    of the two leaves out the text inside the field itself, such as a
    select's options inside its label, and joins its elements' texts with a
    space. The rule reads each value and that value's word-split form: each
    of CARD_FIELD_WORD_BREAKS applied in order, case-sensitive, replacing
    every match with its first group and a space, so cardNumberInput reads
    as "card Number Input" and CVVCode as "CVV Code". Then every match of
    CARD_FIELD_EXEMPT, ignoring case, is replaced with a space in each value
    and in each split form on its own, so an exempt match never runs from one
    attribute into the next, but a match stays when the text before it in its
    form, read before any replacement, ends in a join, unless that text is
    all leading exempt names. The text ends in a join when CARD_FIELD_JOIN,
    ignoring case, matches it, read from the end of the exempt match before
    or from the form's start. The form's leading exempt names are what
    CARD_FIELD_EXEMPT_NAME, ignoring case, matches at the form's start and
    again where each of its matches ends, until it doesn't match, and that
    text is all leading exempt names when one of them ends where
    CARD_FIELD_ARTICLE, ignoring case, matches the rest of it whole. So each
    pattern reads each part of a form once, and the rule takes time in step
    with a value's length. A field skips that step when CARD_FIELD_PAYMENT,
    ignoring case, matches any of its values or their split forms. Its two name forms
    are then its values joined in order with a space and its split forms
    joined the same way, and the field is card-named when CARD_FIELD_NAME,
    ignoring case, matches either name form. CARD_FIELD_NAME matches a
    card's number or security code: number, num, no, code or # after card;
    number, num, no, cid or # after a cc that starts a word, in a name form
    that names no cost center or cost centre, so "Cost center (CC #)" names
    an accounting code while "CC #" names a card's number; cvc, cvc2, cvv,
    cvv2, csc, cvn or ccv as a word of its own or right after card or cc;
    verification or a security code after card; verification value; and
    security code, which counts only when no sentence of the name form that
    holds a security code also holds one of the words sent, texted,
    emailed, SMS, authenticator, captcha, gate and building, each as a word
    of its own, a name form's sentences ending at each period, question
    mark or exclamation mark that white space follows. So a label that says
    a security code was sent, such as "Enter the security code we sent" or
    "We sent a security code to your phone. Enter the security code
    below.", and a bare "Verification code" name a one-time code,
    "Building or gate security code" a door's and a field named captcha and
    labeled "Enter security code" a human check's, not a card's, while
    "Security code (3 digits). It is never sent to the merchant", "Card
    security code. Your security code is never texted or emailed." and
    "Security code (check your email)" name a card's. Before a number, a
    code, verification or a security code, card counts wherever it sits,
    except where it ends one of these words, with no letter or digit right
    before the word: postcard, wildcard, scorecard, discard, placard,
    timecard, keycard, flashcard, scratchcard, railcard or photocard. So
    creditcardnumber, debitcardno, txtcardnumber, ordercardnumber and
    "Credit card or giftcard number" name a card's number, and "Postcard
    code", "Wildcard code", "Scorecard number", discardCode, "placard
    number" and "Photocard number" name none. CARD_FIELD_EXEMPT matches the
    number, code or security code of a card that isn't a payment card, such
    as a gift or e-gift, loyalty, club, points, discount, library or
    insurance card, a health care, medical or prescription card, a
    concession, pension or senior card, a transit, campus or access card
    (bus, Clipper, Oyster, top-up, campus, access, badge or key card), a
    travel or service card (flyer, flier, ff, service or services card), a
    shop's program card (Nectar, Advantage or Payback card), a government
    card (permit, ration, job, EHIC or Ayushman card) or an identity card
    (an ID, identification, green, residence, Social Security, Aadhaar,
    PAN, citizen or voter card, or an employee's or emp ID card; an id, an
    rx, a pan, or an e-gift card's e, with no letter or digit right before
    it, so prepaid's id and Japan's pan never count), with an ID's id right
    after its word or not, so memberIdCardNo and txtEmpIdCardNo are an ID
    card's; and the last four digits of a card's number ("Last 4 digits of
    your card number"), which a sign-in asks for to tell the person's card
    apart. Each word of a transit, campus, access, travel, service,
    government or shop program card, and last, counts only with no letter
    or digit right before it, so "Corporation card number" and "AAdvantage
    card number" stay card-named. Store, smart and OneCard aren't exempt
    words, since such a card may pay, and nor is client, since a bank's
    debit card is a client card, so "Store card number", "Smart card
    number", "OneCard number" and "Client card number or username" name a
    card's number, and so does "Card number (on the back of your bus
    pass)", since the rule reads no word after the number. In these three
    patterns the separators are spaces and . _ - [ ], so card[number] is
    card-named and payment[gift_card][number] is not. CARD_FIELD_JOIN
    matches text that ends in a join: one or more conjunctions (or, and, &,
    +, / or a comma), each followed only by spaces or separators, then at
    most one article (a, an, the, your or any) followed by spaces or
    separators. CARD_FIELD_ARTICLE matches such an article, or nothing.
    CARD_FIELD_EXEMPT_NAME matches spaces or separators, then a name, the
    text up to its first conjunction, then that conjunction and each one
    right after it, each followed only by spaces or separators, when the
    name is exempt: when it ends in an exempt name, or holds neither card
    nor cc and ends in an identifier's number, followed only by spaces or
    separators. So the text before a match keeps it when it ends in a join
    and one of its names, its text before its first join and between one
    join and the next, isn't exempt. An exempt name is one of
    CARD_FIELD_EXEMPT's qualifiers or the name of an ID document (passport,
    license, licence, permit, DL or SSN), a contact (name, phone,
    telephone, mobile, email or username), a checkout code (promo,
    promotional, coupon, voucher or certificate) or a barcode, alone or
    followed by card, code or address, and then by a number or code
    (number, num, no, code or #) or not. An identifier's number is a
    letter or digit, then number, num or no after one or more spaces or
    separators, or # or ID right after it or after spaces or separators,
    as in "Account number", "A-number", "Order no.", "Account#" and
    "ICCID". Or and and count only with no letter or digit right before
    or after them, an article and an exempt name only with none right before
    them, and cc only with no letter right before or after it. So the card
    number stays when a conjunction before it joins it to a name that isn't
    exempt: it stays in "Card or gift card number", "Card or eGift card
    number", "Card or a gift card number", "Payment or rewards card number",
    "Card, gift or loyalty card number", "Card or gift certificate or gift
    card number" and "Card account number or gift card number", and not in
    "Gift or loyalty card number", "Gift, loyalty, or rewards card number",
    "Gift card or library card number", "Driver license or ID card number",
    "Passport, residence permit or ID card number", "Phone number or loyalty
    card number", "Account number or rewards card number" or "Gift card
    number and PIN". CARD_FIELD_JOIN reads the text before the match, which
    an or or an and right before the match ends, while CARD_FIELD_EXEMPT_NAME
    reads the form, where a letter right after an or or an and makes it no
    conjunction, so a match right after an or or an and with nothing between
    them stays: "Gift orgift card number" names a card's number.
    CARD_FIELD_PAYMENT matches a word for a payment card
    with no letter right before or after it: credit, debit, prepaid, CC,
    ATM, EBT, HSA or FSA, or one of the card networks Visa, Mastercard, Amex,
    American Express, Discover, Diners, JCB, UnionPay, Maestro, RuPay and
    Interac. Payment, bank and charge aren't payment words, since they also
    name a checkout's section. So giftCardNumber, payment[gift_card_number],
    payment[gift_card][number], "Library card number", "Gift card #", "Gift
    card code", "Clubcard number", "ID card number", "PAN card number" and
    "Green card number" are ordinary fields, while giftCardCvv, "Card #",
    cardCode, payment[cc_cid], "Benefits card number", "Diners Club card
    number", "Japan card number", "Credit card or gift card number",
    creditOrGiftCardNumber, "Visa gift card number", "Green Dot card
    number", a field named giftCardNumber with the placeholder "Card number"
    and one with the id member and the placeholder "Card number" stay
    card-named. A field whose label reads "Credit card number" is card-named
    whatever its attributes say, and one whose label reads "Gift card
    number" is ordinary when nothing else names a card number. The three
    patterns read Spanish, Portuguese, French, Italian and German too, as
    page.json words it: CARD_FIELD_NAME names a card's number by a number
    word and a card in either order ("Número de tarjeta", "Numéro de votre
    carte", cartao_numero), German Karte or Karten before Nummer, Nr or No
    ("Kreditkartennummer") or Nummer der or Ihrer before a word that ends in
    Karte, and a card's code by Prüfnummer, Prüfziffer or Prüfcode after
    Karte, cryptogramme, and each language's security code, which those
    languages' sent, authenticator and building words veto as English ones
    do. CARD_FIELD_EXEMPT leaves out each language's cards that aren't
    payment cards ("Número de la tarjeta regalo", "Numéro de carte de
    fidélité", "Kundenkartennummer"), a vaccination, health plan, medical,
    disability, volunteer, youth, senior's, citizen, access or rewards card
    among them ("Número de tarjeta de vacunación", "Número do cartão do
    convênio", "Numéro de carte mobilité inclusion", "Numero della Carta
    Giovani", "Ehrenamtskartennummer"), unless an or and a bank's card or
    another card follow ("Número de tarjeta regalo o bancaria"); a fuel
    card pays, so "Tankkartennummer" stays card-named, and so does a cartão
    convênio, a payroll card, with no do or da before convênio;
    CARD_FIELD_JOIN and CARD_FIELD_EXEMPT_NAME read German's oder, und and
    bzw as conjunctions; and CARD_FIELD_PAYMENT reads crédito, crédit,
    débito and débit, and Kredit, Debit, EC, Giro and Bank right before
    Karte. A word of those languages that starts a word has no letter, an
    accented one included, or digit right before it. The patterns keep
    their i flag and take no u flag, as page.json reads them and the pod
    holds them. Where labels or aria-labelledby holds several texts,
    CARD_FIELD_EXEMPT reads them joined with a space as one text, but apart
    where a match of CARD_FIELD_APART (PAN, then card) runs from one text
    into the next, so a visually hidden "PAN" label before "Card number"
    doesn't read as India's PAN card's number, while an "Aadhaar" heading
    and a "card number" label, or a "Gift card" heading and a "Number"
    label, stay an exempt card's. A field whose
    name or id, ignoring case, is one of CARD_FIELD_EXACT_NAMES is
    card-named too, unless the browser holds it and the other fields of its
    form so named to maxlengths no card's number fits together
    (CARD_FIELD_LENGTH_TYPES), or no value holds a payment word and either
    CARD_FIELD_EXEMPT matches one of its values or split forms or
    CARD_FIELD_EXACT_EXEMPT matches its other values. A card-named
    field is a secret field: a read never carries its value, a screenshot
    blacks it out, a type, a select or an editing key into it answers 403
    password_field, and a page read never reads a frame that holds one. The
    page's world reads it (`cardNamed` and `isSecret` in
    src/main/browser-page-script.ts, which leaves out a textarea itself). */
export const CARD_FIELD_NAME = /(^|[^a-z0-9]|card|cc)(cvc2?|cvv2?|csc|cvn|ccv)([^a-z0-9]|$)|(?<!(?<![a-z0-9])post)(?<!(?<![a-z0-9])wild)(?<!(?<![a-z0-9])score)(?<!(?<![a-z0-9])dis)(?<!(?<![a-z0-9])pla)(?<!(?<![a-z0-9])time)(?<!(?<![a-z0-9])key)(?<!(?<![a-z0-9])flash)(?<!(?<![a-z0-9])scratch)(?<!(?<![a-z0-9])rail)(?<!(?<![a-z0-9])photo)card[\s._\[\]-]*(numbers?|num|no|code|#)(?![a-z])|^(?![\s\S]*?cost[\s._\[\]-]*cent(er|re))[\s\S]*?(^|[^a-z0-9])cc[\s._\[\]-]*(numbers?|num|no|cid|#)(?![a-z])|(?<!(?<![a-z0-9])post)(?<!(?<![a-z0-9])wild)(?<!(?<![a-z0-9])score)(?<!(?<![a-z0-9])dis)(?<!(?<![a-z0-9])pla)(?<!(?<![a-z0-9])time)(?<!(?<![a-z0-9])key)(?<!(?<![a-z0-9])flash)(?<!(?<![a-z0-9])scratch)(?<!(?<![a-z0-9])rail)(?<!(?<![a-z0-9])photo)card[\s._\[\]-]*(verification|(security[\s._\[\]-]*code|c[oó]d(igo)?[\s._\[\]-]*(de[\s._\[\]-]*)?(seguridad|seguran[cç]a)|code[\s._\[\]-]*(de[\s._\[\]-]*)?s[eé]curit[eé]|codice[\s._\[\]-]*(di[\s._\[\]-]*)?sicurezza|sicherheits[\s._\[\]-]*(code|nummer)))|verification[\s._\[\]-]*value|^(?![\s\S]*?(^|[.!?]\s)(?=((?![.!?]\s)[\s\S])*(security[\s._\[\]-]*code|c[oó]d(igo)?[\s._\[\]-]*(de[\s._\[\]-]*)?(seguridad|seguran[cç]a)|code[\s._\[\]-]*(de[\s._\[\]-]*)?s[eé]curit[eé]|codice[\s._\[\]-]*(di[\s._\[\]-]*)?sicurezza|sicherheits[\s._\[\]-]*(code|nummer)))((?![.!?]\s)[\s\S])*(?<![a-z])(sent|texted|e[\s._\[\]-]*mailed|sms|authenticator|captcha|gate|building|enviad[oa]s?|enviamos|enviaremos|envi[oó]|autenticador|edificio|port[oó]n|port[aã]o|pr[eé]dio|gesendet|geschickt|zugesandt|zugeschickt|geb(ä|ae)ude|envoy[eé]e?s?|envoyons|enverrons|authentificat(eur|ion)|b[aâ]timent|immeuble|portail|inviat[oaie]|inviamo|invieremo|autenticatore|cancello)(?![a-z]))[\s\S]*?(security[\s._\[\]-]*code|c[oó]d(igo)?[\s._\[\]-]*(de[\s._\[\]-]*)?(seguridad|seguran[cç]a)|code[\s._\[\]-]*(de[\s._\[\]-]*)?s[eé]curit[eé]|codice[\s._\[\]-]*(di[\s._\[\]-]*)?sicurezza|sicherheits[\s._\[\]-]*(code|nummer))|(?<![a-z0-9\u00c0-\u024f])(n[uú]m([eé]ro)?|nro|nr|n\.?[º°]|no\.|n\.)[\s._\[\]-]*((de|do|da|di|del|della|dello|dell|du|des)(?![a-z0-9\u00c0-\u024f])[\s._\[\]-]*|d['’][\s._\[\]-]*)?((la|el|le|tu|su|seu|sua|votre|ta|tua|vostra|vuestra)(?![a-z0-9\u00c0-\u024f])[\s._\[\]-]*)?(tarjetas?|cart[aã]o|cart[õo]es|cartes?|carta)(?![a-z0-9\u00c0-\u024f])|(?<![a-z0-9\u00c0-\u024f])(tarjetas?|cart[aã]o|cart[õo]es|cartes?|carta)(?![a-z0-9\u00c0-\u024f])[\s._\[\]-]*((de|do|da|di|del|della|dello|dell|du|des)(?![a-z0-9\u00c0-\u024f])[\s._\[\]-]*|d['’][\s._\[\]-]*)?(n[uú]m([eé]ro)?|nro|nr|n\.?[º°])(?![a-z0-9\u00c0-\u024f])|karten?[\s._\[\]-]*(nummern?|nr|no)(?![a-z0-9\u00c0-\u024f])|(?<![a-z0-9\u00c0-\u024f])nummer[\s._\[\]-]+(der|ihrer|deiner|eurer)[\s._\[\]-]+[a-z\u00c0-\u024f]*karte(?![a-z0-9\u00c0-\u024f])|pr(ü|ue|u)fnummer|karten?[\s._\[\]-]*pr(ü|ue|u)f(ziffer|code)|(?<![a-z0-9\u00c0-\u024f])cryptogramme/i;
export const CARD_FIELD_EXEMPT = /(((?<![a-z0-9])e[\s._\[\]-]*)?gift|loyalty|rewards?|club|points|discount|library|members?(hip)?|insurance|health([\s._\[\]-]*(care|plan))?|medical|medicare|medicaid|prescription|(?<![a-z0-9])rx|vaccin(e|ation)s?|immuni[sz]ation|disabilit(y|ies)|volunteers?|youth|concession|pension|seniors?|student|transit|sim|national[\s._\[\]-]*id|identity|identification|(?<![a-z0-9])id|green|residen(t|ce|cy)|social[\s._\[\]-]*security|aadhaa?r|(?<![a-z0-9])pan|citizen(ship)?|voter|(?<![a-z0-9])bus|(?<![a-z0-9])clipper|(?<![a-z0-9])oyster|(?<![a-z0-9])top[\s._\[\]-]*up|(?<![a-z0-9])campus|(?<![a-z0-9])access|(?<![a-z0-9])badge|(?<![a-z0-9])key|(?<![a-z0-9])services?|(?<![a-z0-9])fl[yi]er|(?<![a-z0-9])ff|(?<![a-z0-9])permit|(?<![a-z0-9])ration|(?<![a-z0-9])job|(?<![a-z0-9])ehic|(?<![a-z0-9])ayushman|(?<![a-z0-9])nectar|(?<![a-z0-9])advantage|(?<![a-z0-9])payback|emp(loyee)?[\s._\[\]-]*id|(?<![a-z0-9])last[\s._\[\]-]*(4|four)[\s._\[\]-]*(digits?[\s._\[\]-]*)?(of[\s._\[\]-]*)?((the|your)[\s._\[\]-]*)?)([\s._\[\]-]*id)?[\s._\[\]-]*card[\s._\[\]-]*((numbers?|num|no|code|#)|(security[\s._\[\]-]*code|c[oó]d(igo)?[\s._\[\]-]*(de[\s._\[\]-]*)?(seguridad|seguran[cç]a)|code[\s._\[\]-]*(de[\s._\[\]-]*)?s[eé]curit[eé]|codice[\s._\[\]-]*(di[\s._\[\]-]*)?sicurezza|sicherheits[\s._\[\]-]*(code|nummer)))(?![a-z])|(?<![a-z0-9\u00c0-\u024f])(n[uú]m([eé]ro)?|nro|nr|n\.?[º°]|no\.|n\.)[\s._\[\]-]*((de|do|da|di|del|della|dello|dell|du|des)(?![a-z0-9\u00c0-\u024f])[\s._\[\]-]*|d['’][\s._\[\]-]*)?((la|el|le|tu|su|seu|sua|votre|ta|tua|vostra|vuestra)(?![a-z0-9\u00c0-\u024f])[\s._\[\]-]*)?(tarjetas?|cart[aã]o|cart[õo]es|cartes?|carta)(?![a-z0-9\u00c0-\u024f])[\s._\[\]-]*((de|do|da|di|del|della|dello|dell|du|des)(?![a-z0-9\u00c0-\u024f])[\s._\[\]-]*|d['’][\s._\[\]-]*)?((la|el|le|lo)(?![a-z0-9\u00c0-\u024f])[\s._\[\]-]*)?(regalo|presente|cadeau|fidelidad|fideliza(ci[oó]n|[cç][aã]o)|fidelidade|fid[eé]lit[eé]|fedelt[aà]|puntos|pontos|points|punti|vantaggi|s[oó]cios?|miembros?|membros?|membres?|adh[eé]rent|bibliotecas?|biblioth[eè]que|transport(es?|s)?|trasport[oi]|navigo|sube|bip|estudiantes?|estudante|[eé]tudiants?|studente|universitari[oa]|sanitari[oa]|salud|sa[uú]de|nacional[\s._\[\]-]*de[\s._\[\]-]*sa[uú]de|seguro|vitale|mutuelle|sant[eé]|assurance|salute|assicurazione|(nazionale|regionale)[\s._\[\]-]*dei[\s._\[\]-]*servizi|(?<=(do|[aã]o)[\s._\[\]-])sus|identidad|identidade|identit[eé]|identit[aà]|cidad[aã]o|residencia|resid[eê]ncia|s[eé]jour|r[eé]siden(t|ce)|soggiorno|[eé]lecteur|[eé]lectorale|elettorale|embarque|embarquement|imbarco|profesional|professionnelle|sim|visita|visite|grise|circulaci[oó]n|circolazione|propiedad|descuento|desconto|r[eé]duction|sconto|empleado|funcion[aá]rio|employ[eé]|dipendente|abono|abonad[oa]|abonnement|vacunaci[oó]n|vacunas?|vacina[cç][aã]o|vacinas?|vaccinations?|vaccinazion[ei]|vaccinal[ei]|(?<=d[oa][\s._\[\]-])conv[eê]nio|plano[\s._\[\]-]*de[\s._\[\]-]*sa[uú]de|obra[\s._\[\]-]*social|tiers[\s._\[\]-]*payant|m[eé]dic(a|o|ale?)s?|discapacidad|minusval[ií]a|(pessoa[\s._\[\]-]*com[\s._\[\]-]*)?defici[eê]ncia|mobilit[eé][\s._\[\]-]*inclusion|invalidit[eéaà]|handicap|(europea[\s._\[\]-]*(della[\s._\[\]-]*)?)?disabilit[aà]|volunt[aá]ri(o|a|ado)s?|b[eé]n[eé]vol(es?|at)|volontari(ato?|[oa])?|j[oó]venes|joven|juventud|jovem|jovens|juventude|jeunes?|jeunesse|giovan[ie]|giovent[uù]|jubilad[oa]s?|pensionistas?|mayores|tercera[\s._\[\]-]*edad|aposentad[oa]s?|idos[oa]s?|melhor[\s._\[\]-]*idade|retrait[eé]e?s?|s[eé]niors?|pensionat[oi]|anzian[oi]|ciudadan[oa]s?|citoyen(ne)?s?|cittadin(o|a|i|anza)|acceso|acesso|acc[eè]s|accesso|recompensas?|r[eé]compenses?|premi)(?![a-z0-9\u00c0-\u024f])(?![\s._\[\]-]*((o|u|ou|oppure|od)(?![a-z0-9\u00c0-\u024f])|\/)[\s._\[\]-]*((de|do|da|di|del|della|dello|dell|du|des)(?![a-z0-9\u00c0-\u024f])[\s._\[\]-]*|d['’][\s._\[\]-]*)?((la|el|le|tu|su|seu|sua|votre|ta|tua|vostra|vuestra)(?![a-z0-9\u00c0-\u024f])[\s._\[\]-]*)?(banc[aá]ri[oa]|bancaire|(tarjetas?|cart[aã]o|cart[õo]es|cartes?|carta)(?![a-z0-9\u00c0-\u024f])))|(kunden|geschenk|gutschein|mitglieds?|bonus|treue|vorteils|rabatt|punkte|club|klub|payback|bahn|fahr|eintritts|dauer|jahres|monats|wochen|saison|sim|versicherten|gesundheits|krankenkassen|studenten|studierenden|sch(ü|ue)ler|bibliotheks?|b(ü|ue)cherei|leser|mensa|park|zutritts|zugangs|mitarbeiter|dienst|ausweis|visiten|post|land|speise|ehrenamts?|freiwilligen|jugend|impf|behinderten|senioren|patienten|b(ü|ue)rger)[\s._\[\]-]*karten?[\s._\[\]-]*(nummern?|nr|no)(?![a-z0-9\u00c0-\u024f])|(?<![a-z0-9\u00c0-\u024f])nummer[\s._\[\]-]+(der|ihrer|deiner|eurer)[\s._\[\]-]+[a-z\u00c0-\u024f]*?(kunden|geschenk|gutschein|mitglieds?|bonus|treue|vorteils|rabatt|punkte|club|klub|payback|bahn|fahr|eintritts|dauer|jahres|monats|wochen|saison|sim|versicherten|gesundheits|krankenkassen|studenten|studierenden|sch(ü|ue)ler|bibliotheks?|b(ü|ue)cherei|leser|mensa|park|zutritts|zugangs|mitarbeiter|dienst|ausweis|visiten|post|land|speise|ehrenamts?|freiwilligen|jugend|impf|behinderten|senioren|patienten|b(ü|ue)rger)[\s._\[\]-]*karte(?![a-z0-9\u00c0-\u024f])/i;
export const CARD_FIELD_JOIN = /^([\s\S]*[^&+/,\s._\[\]-](?<!(?<![a-z0-9])or)(?<!(?<![a-z0-9])and)(?<!(?<![a-z0-9])oder)(?<!(?<![a-z0-9])und)(?<!(?<![a-z0-9])bzw))?[\s._\[\]-]*(((?<![a-z0-9])(or|and|oder|und|bzw)(?![a-z0-9])|[&+/,])[\s._\[\]-]*)+((?<![a-z0-9])(a|an|the|your|any)[\s._\[\]-]+)?$/i;
export const CARD_FIELD_EXEMPT_NAME = /[\s._\[\]-]*(?![\s._\[\]-])(?=(((?!((?<![a-z0-9])(or|and|oder|und|bzw)(?![a-z0-9])|[&+/,]))[\s\S])*(?<![a-z0-9])((((?<![a-z0-9])e[\s._\[\]-]*)?gift|loyalty|rewards?|club|points|discount|library|members?(hip)?|insurance|health([\s._\[\]-]*(care|plan))?|medical|medicare|medicaid|prescription|(?<![a-z0-9])rx|vaccin(e|ation)s?|immuni[sz]ation|disabilit(y|ies)|volunteers?|youth|concession|pension|seniors?|student|transit|sim|national[\s._\[\]-]*id|identity|identification|(?<![a-z0-9])id|green|residen(t|ce|cy)|social[\s._\[\]-]*security|aadhaa?r|(?<![a-z0-9])pan|citizen(ship)?|voter|(?<![a-z0-9])bus|(?<![a-z0-9])clipper|(?<![a-z0-9])oyster|(?<![a-z0-9])top[\s._\[\]-]*up|(?<![a-z0-9])campus|(?<![a-z0-9])access|(?<![a-z0-9])badge|(?<![a-z0-9])key|(?<![a-z0-9])services?|(?<![a-z0-9])fl[yi]er|(?<![a-z0-9])ff|(?<![a-z0-9])permit|(?<![a-z0-9])ration|(?<![a-z0-9])job|(?<![a-z0-9])ehic|(?<![a-z0-9])ayushman|(?<![a-z0-9])nectar|(?<![a-z0-9])advantage|(?<![a-z0-9])payback|emp(loyee)?[\s._\[\]-]*id|(?<![a-z0-9])last[\s._\[\]-]*(4|four)[\s._\[\]-]*(digits?[\s._\[\]-]*)?(of[\s._\[\]-]*)?((the|your)[\s._\[\]-]*)?)|(passport|licen[cs]e|permit|dl|ssn|name|(tele)?phone|mobile|e[\s._\[\]-]*mail|user[\s._\[\]-]*name|promo(tion(al)?)?|coupon|voucher|certificate|bar[\s._\[\]-]*code))([\s._\[\]-]*(card|code|address))?([\s._\[\]-]*(numbers?|num|no|code|#))?|((?!((?<![a-z0-9])(or|and|oder|und|bzw)(?![a-z0-9])|[&+/,])|card|(?<![a-z])cc(?![a-z]))[\s\S])*[a-z0-9]([\s._\[\]-]+(numbers?|num|no)|[\s._\[\]-]*(#|id)))[\s._\[\]-]*((?<![a-z0-9])(or|and|oder|und|bzw)(?![a-z0-9])|[&+/,]))((?!((?<![a-z0-9])(or|and|oder|und|bzw)(?![a-z0-9])|[&+/,]))[\s\S])*(((?<![a-z0-9])(or|and|oder|und|bzw)(?![a-z0-9])|[&+/,])[\s._\[\]-]*)+/iy;
export const CARD_FIELD_ARTICLE = /^((?<![a-z0-9])(a|an|the|your|any)[\s._\[\]-]+)?$/i;
export const CARD_FIELD_APART = /(?<![a-z0-9])pan[\s._\[\]-]*card/i;
export const CARD_FIELD_PAYMENT = /(?<![a-z])(credit|debit|cr[eé]dito|crédit|d[eé]bito|débit|prepaid|cc|atm|ebt|hsa|fsa|visa|master[\s._-]*card|am[\s._-]*ex|american[\s._-]*express|discover|diners|jcb|union[\s._-]*pay|maestro|ru[\s._-]*pay|interac)(?![a-z])|(?<![a-z])(kredit|debit|ec|giro|bank)(?=[\s._-]*karte)/i;
export const CARD_FIELD_WORD_BREAKS: readonly RegExp[] = [/([a-z0-9])(?=[A-Z])/g, /([A-Z])(?=[A-Z][a-z])/g];
export const CARD_FIELD_ATTRIBUTES: readonly string[] = ['name', 'id', 'aria-label', 'placeholder', 'labels', 'aria-labelledby'];
/** The input types the card rule never names, as page.json's
    `card_field_skipped_types` pins them and the pod host holds them under
    the same name: an input of one of these, its type attribute read
    ignoring case, is no field a person types a card's number in. */
export const CARD_FIELD_SKIPPED_TYPES: readonly string[] = ['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'range', 'color', 'hidden'];
/** The names and ids that name a field for a card on their own, as
    page.json's `card_field_exact_names` pins them and the pod host holds
    them under the same name: pan, a card's primary account number, as
    payment forms name its field. A field whose name or id, ignoring case,
    is one of them is card-named, unless the browser holds it and the other
    fields of its form so named to maxlengths no card's number fits
    together (CARD_FIELD_LENGTH_TYPES), or no value
    or split form holds a payment word (CARD_FIELD_PAYMENT) and either
    CARD_FIELD_EXEMPT matches one of them or CARD_FIELD_EXACT_EXEMPT
    matches the field's other values, so a field named pan and labeled "PAN
    card number" or "Permanent Account Number (PAN)", India's tax ID, stays
    ordinary, and so does a KYC form's field named pan and labeled "PAN"
    whose maxlength is 10. A name or an id is one value, so pan is never a
    word inside a longer one, such as Japan. */
export const CARD_FIELD_EXACT_NAMES: readonly string[] = ['pan'];
/** How CARD_FIELD_EXACT_EXEMPT's text joins a field's other values, as
    page.json words it: a space, a bar and a space. It also joins the texts
    of a field's several labels, or of the several elements its
    aria-labelledby names, inside one value, where CARD_FIELD_EXEMPT and
    CARD_FIELD_EXACT_EXEMPT read them for a field CARD_FIELD_EXACT_NAMES
    names, while CARD_FIELD_PAYMENT and CARD_FIELD_NAME read them joined
    with a space. The bar is none of either pattern's separators (spaces,
    `.`, `_`, `-`, `[` and `]`), so no word runs from one value, or one
    element's text, into the next: a field whose placeholder is "PAN" and
    whose label is "Card", one with two labels "PAN" and "Card" or "PAN"
    and "Card number", and one whose aria-labelledby names a "PAN" element
    and a "Card" element each name no PAN card and stay card-named. An
    exempt card's number one element names whole still counts, so a field
    named pan whose aria-labelledby names a "Library account" element and a
    "Library card number" element is ordinary. */
export const CARD_FIELD_EXACT_JOIN = ' | ';
/** The fewest digits a payment card's number holds (12 to 19). */
export const CARD_NUMBER_MIN_DIGITS = 12;
/** The input types the browser holds to their maxlength, as an input's
    type property gives them (text for a missing type or one the browser
    doesn't know), as page.json words them. A field's room is its
    maxLength, the browser's reading of its maxlength attribute, where it
    is an input of one of these types and its maxLength is 1 or more; any
    other field's room has no limit: one with no maxlength, 0 or one the
    browser can't read (-1), a number input, which takes a card's number
    past its maxlength, and a select. A field CARD_FIELD_EXACT_NAMES names
    is ordinary, whatever its values say, when its room and that of each
    other field of its form that the card rule reads and
    CARD_FIELD_EXACT_NAMES names (with no form, of its document or shadow
    root with no form) add up to below CARD_NUMBER_MIN_DIGITS: a KYC form
    holds India's PAN, ten characters, so, and no card's number fits, while
    four boxes named pan held to 4 each take one. Otherwise the field's
    values decide. Only that step reads maxlength, so a CVV's field with
    maxlength 3 stays card-named by CARD_FIELD_NAME. */
export const CARD_FIELD_LENGTH_TYPES: readonly string[] = ['text', 'search', 'url', 'tel', 'email', 'password'];
/** What the other values of a field CARD_FIELD_EXACT_NAMES names say when
    it holds India's PAN, a tax ID that Indian forms name pan too, as
    page.json's `card_field_exact_exempt` pins it and the pod host holds it
    under the same name. It is read ignoring case, once, over the values of
    the field's CARD_FIELD_ATTRIBUTES other than its name and id (its
    aria-label, placeholder, labels and aria-labelledby) joined in that
    order with CARD_FIELD_EXACT_JOIN, and it matches a PAN card (PAN card,
    or Pancard run together), Aadhaar or Aadhar, a permanent account
    number, income tax, ITR, a PAN's shape (ABCDE1234F), or Hindi's पैन,
    स्थायी खाता संख्या or आयकर, each with no letter or digit, or Devanagari
    letter or sign, right before or after it; unless those values also name a card other than the
    PAN card, a card in Spanish, Portuguese, French, Italian or German, or a
    primary account number, use Hindi's credit or debit, or hold a card
    number's digits or mask. PAN on its own doesn't count, since a payment
    form names a card's number PAN too. So a field named pan and labeled
    "Permanent Account Number (PAN)" or "पैन नंबर", or whose placeholder is
    ABCDE1234F, stays ordinary, while one labeled "PAN", "Card PAN" or "PAN
    (primary account number)", or labeled "PAN card" with the placeholder
    "4111 1111 1111 1111", stays card-named. The name and id stay out of
    the text, since pan is PAN's word. The pattern is anchored and reads a
    value in time linear in its length. */
export const CARD_FIELD_EXACT_EXEMPT = /^(?![\s\S]*?((?<!(?<![a-z0-9])pan)(?<!(?<![a-z0-9])pan[\s._\[\]-])card|(?<!पैन)(?<!पैन[\s._\[\]-])कार्ड|(?<![a-z0-9\u00c0-\u024f])(tarjetas?|cart[aã]o|cart[õo]es|cartes?|carta)(?![a-z0-9\u00c0-\u024f])|karte|primary[\s._\[\]-]*account|क्रेडिट|डेबिट|(?<![0-9x•*])[0-9x•*]{4}([\s-]?[0-9x•*]{4,6}){2}[\s-]?[0-9x•*]{1,5}))[\s\S]*?((?<![a-z0-9])(pan[\s._\[\]-]*card|aadhaa?r|itr|permanent[\s._\[\]-]*account[\s._\[\]-]*(number|no)|income[\s._\[\]-]*tax|[a-z]{5}[0-9]{4}[a-z])(?![a-z0-9])|(?<![\u0900-\u097f])(पैन|स्थायी\s*खाता\s*संख्या|आयकर)(?![\u0900-\u097f]))/i;

/** anton's STEP_ACTIONS (anton/core/browser/tool.py). */
export const STEP_ACTIONS = [
  'click', 'type', 'press', 'select', 'scroll', 'hover', 'drag',
  'back', 'forward', 'reload', 'wait', 'navigate',
] as const;
export type StepAction = (typeof STEP_ACTIONS)[number];

// ---- Answers -------------------------------------------------------------

export type ControlHolder = 'agent' | 'human';
export type ControlBy = 'agent' | 'person';

/** Who holds the browser. `seq` rises by one with every change; `by` says who
    made it. Only the person hands the browser back (holder agent, by person). */
export interface Control {
  holder: ControlHolder;
  reason: string;
  /** Epoch milliseconds of the last change. */
  since: number;
  seq: number;
  by: ControlBy;
}

/** POST /sessions/{id}/control's answer: the control record, and whether
    this host watches the hand-over for what it waits for (`wait_for`), so it
    comes back by itself once the person did it. anton promises that only
    when `watching` is true; a host that predates the field omits it. */
export interface ControlAnswer extends Control {
  watching: boolean;
}

/** POST /sessions: 201 for a new session, 200 with `resumed` for one that
    exists. `url` is null before a page loads. anton discards the answer. */
export interface OpenSessionAnswer {
  session_id: string;
  resumed: boolean;
  url: string | null;
}

/** GET /sessions/{id}. Answers even while the person holds control. `url` is
    null and `title` empty before a page loads. */
export interface SessionInfo {
  session_id: string;
  running: boolean;
  url: string | null;
  title: string;
  viewers: number;
  control: Control;
  created_at: string;
  last_active_at: string;
}

export interface PageElement {
  id: number;
  role: string;
  name: string;
  value?: string;
  /** A secret field (password, one-time code, card): its value is never sent. */
  value_hidden?: true;
  type?: 'password';
  checked?: boolean;
  disabled?: true;
  offscreen?: true;
  options?: string[];
}

/** A child frame's element. It has no id, so a step reaches it only by
    position, and it never carries a field's value: no value, a select's
    chosen option included, and no checked state. A select keeps its
    options. */
export interface PageFrameElement {
  role: string;
  name: string;
  disabled?: true;
  offscreen?: true;
  options?: string[];
}

/** A frame's content box in the screenshot's pixels. */
export interface FrameBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A frame element's top-left in its document's content, in whole CSS
    pixels: its top-left in the view plus the scroll of every scrolling
    element it is laid out in and the page's, so no scroll changes it. */
export interface FramePoint {
  x: number;
  y: number;
}

/** A rendered child frame. `url` is origin and path for http and https,
    about:blank or about:srcdoc, otherwise the scheme alone. A placed frame
    has its `box` and `at`; `box` is null, with no `at`, for a frame the host
    can't place. Only a read frame carries what it holds. `secret` is true,
    read or not, when the frame, or a frame inside it at any depth, is on a
    PAYMENT_FRAME_HOSTS host or holds a secret, card-named or sign-in field;
    false when the host looked into the frame and every frame inside it
    within FRAMES_PHASE_MS and found neither; and left out when it couldn't
    look into one of them in that time. A frame still loading its page is
    judged by the address its element names. anton watches no hand-over on
    a page that lists a frame whose `secret` isn't false. A frame that holds
    such a field itself is never read; one read may still be secret for a
    frame inside it. */
export type PageFrame =
  | { url: string; read: false; box: null; secret?: boolean }
  | { url: string; read: false; box: FrameBox; at: FramePoint; offscreen?: true; secret?: boolean }
  | {
    url: string;
    read: true;
    box: FrameBox;
    at: FramePoint;
    offscreen?: true;
    secret?: boolean;
    elements: PageFrameElement[];
    text: string;
    truncated: boolean;
  };

/** A check frame the person can see. */
export interface Challenge {
  host: string;
  kind: string;
}

export interface PageScroll {
  y: number;
  height: number;
  viewport: number;
}

/** What holds the focus (page.json's `focus_on`): element N of `elements`;
    the frame at `frames[frame]`, anywhere inside it when the read didn't
    read it and on a node of its own page when it did, or null for a frame
    `frames` doesn't list, such as one inside a frame the read read; a node
    of the page's own document, its shadow roots included, that `elements`
    doesn't list (past the cap, a canvas, a scroll pane), with `picks`,
    whether its arrow keys pick: true for a radio, an option, a select, a
    listbox or a combobox, by its tag, its input type or its role, and for
    a node whose aria-activedescendant names a radio or an option, false
    for any other node, and true when the host can't tell; or nothing, the
    page's body or root element having the focus. anton holds a picking key
    with no element by it. */
export type FocusOn =
  | { kind: 'element'; element: number }
  | { kind: 'frame'; frame: number | null }
  | { kind: 'unlisted'; picks: boolean }
  | { kind: 'none' };

/** GET /sessions/{id}/page. */
export interface PageSnapshot {
  url: string;
  title: string;
  scroll: PageScroll;
  elements: PageElement[];
  text: string;
  /** More elements exist than `elements` lists. */
  truncated: boolean;
  challenges: Challenge[];
  /** The page's rendered child frames, on-screen first, and after them,
      unread, the frames inside each frame the read read, as page.json lets
      a host list them (readFrames in src/main/browser-page-script.ts, and
      ElectronTab.read in src/main/browser-view.ts for one only the frame
      tree places). */
  frames: PageFrame[];
  /** Whether a child frame of the page that `frames` leaves out because it
      isn't rendered (inside a display: none, hidden or closed details
      element), and that sits inside a form element, may hold a payment:
      true when one of them, or a frame inside it at any depth, is on a
      PAYMENT_FRAME_HOSTS host or holds a secret, card-named or sign-in
      field; false when the host looked into each of them within
      FRAMES_PHASE_MS and found neither, a page with none included; left out
      when it couldn't look into one in that time. anton watches no
      hand-over on a page whose flag isn't false. */
  unlisted_secret_frame?: boolean;
  /** An opaque token naming the node the focus rests on, the deepest one
      through frames this host can read, and that frame's element when the
      focus is inside a frame it can't read: equal tokens mean the same
      node. This host names it by its frame and its backend node id
      (FrameReads.focusRead in src/main/browser-frames.ts), and leaves it
      out only while nothing has the focus or it can't read the page at all
      (the debugger is held elsewhere, or the read times out). */
  focus?: string;
  /** What holds the focus (FocusOn), as the page's world follows it
      through open shadow roots and into a frame the read read, and the
      debugger on into a closed shadow root where the world stops at its
      host, and into a frame there, which `frames` lists with no box by its
      address (focusOnOf in src/main/browser-page-script.ts). Sent on every
      read that asks for the focus, as anton's page reads and a step's
      include_page do; left out only when the debugger must follow the
      focus and couldn't in time. */
  focus_on?: FocusOn;
}

/** What a step did to the page: whether it changed what the page shows,
    or null when the host can't tell (a frame, canvas or media element in
    view or under the step, a hover, a wait, a page it couldn't watch, or a
    change the person's input during the step may have made). */
export interface StepOutcome {
  changed: boolean | null;
}

/** POST /sessions/{id}/action. */
export interface ActionAnswer extends StepOutcome {
  ok: true;
  url: string;
  page?: PageSnapshot;
  /** Sent only on a step the browser passed to the person during, past
      its last check (a Take over too late to stop it), which carries no page
      and changed null: the Take over ended its wait, settle or page load
      there (action.json). A Take over that stopped the step answers 409
      human_in_control instead. */
  taken_over?: true;
}

export interface Tab {
  id: string;
  url: string;
  title: string;
  active: boolean;
}

/** A site the person signed in to, as this browser records it. */
export interface Site {
  site: string;
  account_hint: string;
  noted_at: string;
  cookies_present: boolean;
  cookies_expire_at: string | null;
}

export interface SavedTab {
  name: string;
  url: string;
  notes: string;
  saved_at: string;
}

/** Every refusal's `error`. anton maps each code to its own reason. */
export type BridgeErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'too_large'
  | 'password_field'
  | 'person_only'
  | 'tab_not_found'
  | 'too_many_saved_tabs'
  | 'human_in_control'
  | 'not_a_text_field'
  | 'focus_unreadable'
  | 'stale_element'
  | 'page_blocked'
  | 'page_busy'
  | 'browser_unavailable'
  | 'at_capacity'
  | 'internal';

export const BRIDGE_ERROR_STATUS: Record<BridgeErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  password_field: 403,
  person_only: 403,
  not_found: 404,
  tab_not_found: 404,
  too_large: 413,
  too_many_saved_tabs: 409,
  human_in_control: 409,
  not_a_text_field: 409,
  focus_unreadable: 409,
  stale_element: 409,
  page_blocked: 409,
  page_busy: 409,
  internal: 500,
  browser_unavailable: 503,
  at_capacity: 503,
};

export interface BridgeErrorBody {
  error: BridgeErrorCode;
  message: string;
}

/** A refusal any layer of the host can raise; the bridge turns it into
    `{error, message}` with the code's status. */
export class BridgeError extends Error {
  readonly code: BridgeErrorCode;

  constructor(code: BridgeErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'BridgeError';
  }

  get status(): number {
    return BRIDGE_ERROR_STATUS[this.code];
  }

  body(): BridgeErrorBody {
    return { error: this.code, message: this.message };
  }
}

// ---- Requests ------------------------------------------------------------

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const refuse = <T>(message: string): Parsed<T> => ({ ok: false, message });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface PointTarget { x: number; y: number }
export interface ElementTarget { element: number }
export type StepTarget = PointTarget | ElementTarget;
export type MouseButton = 'left' | 'right' | 'middle';
export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

/** A checked step. A type step names its field by number, or, with
    `focused`, types into whatever has the focus: a frame's field has no
    number, so the model clicks it by position first. A focused type types at
    the caret and clears nothing, and the host types it only into a text entry
    that isn't read only, disabled, secret or named for a card (typeIntoFocus
    in src/main/browser-input.ts). */
export type Step =
  | { action: 'click'; target: StepTarget; button: MouseButton; clicks: 1 | 2 | 3 }
  | { action: 'type'; focused?: false; element: number; text: string; clear: boolean; submit: boolean }
  | { action: 'type'; focused: true; text: string; submit: boolean }
  | { action: 'press'; key: string; element?: number }
  | { action: 'select'; element: number; values: string[] }
  | { action: 'scroll'; direction: ScrollDirection; amount: number; element?: number }
  | { action: 'hover'; target: StepTarget }
  | { action: 'drag'; from: StepTarget; to: StepTarget }
  | { action: 'back' }
  | { action: 'forward' }
  | { action: 'reload' }
  | { action: 'wait'; ms: number }
  | { action: 'navigate'; url: string };

/** POST /sessions/{id}/action, checked. Points are in page CSS pixels, or in
    the latest screenshot's pixels when `coords` is "screenshot".
    `intoFrame` is the body's into_frame. anton sends true after the person
    approves a one-step card for a step whose point may land in a frame,
    whatever held the step: a click by position anton raised for the frame,
    a click on a consent page, or a drag from a commit control. It sends
    false on every other body, a click after the person's approval of
    clicks by position on the page included. With true, a press or a drag's
    release is bound to the frame under its point when the step starts: it
    goes only into that frame, at the address it had then, and is refused
    once that frame moved away, another lies there, it navigated, or the
    debugger can't say which frame lies there, and so is one where a frame
    arrived under a point that had none. A press goes only onto an element
    with the role and accessible name of the one under the point in that
    frame when the step starts, and is refused once another lies there, as
    when a hash-routed widget swaps a Remove button in under the point; the
    same button drawn again as a new element still presses. Where the host
    can't read what lies there (a payment provider's frame, a frame at no
    address, or a read that fails or runs past its limit), a press is bound
    to that frame's moves within its document instead, and is refused once
    the frame moved after the step began, to the same address and away and
    back included. A drag's
    release goes by the frame alone, never by what lies under the drop
    point, since a drag moves what it drags there (frameGuard in
    src/main/browser-input.ts).
    Anything else, a missing field included, is
    false, and a press or a drag's release whose point lands in a frame,
    when the step starts or just before it, is refused. A type with focused
    true presses at no point, so into_frame never stops it. */
export interface StepRequest {
  step: Step;
  coords: 'page' | 'screenshot';
  includePage: boolean;
  intoFrame: boolean;
}

const BUTTONS: readonly MouseButton[] = ['left', 'right', 'middle'];
const SCROLL_DIRECTIONS: readonly ScrollDirection[] = ['up', 'down', 'left', 'right'];
const DEFAULT_SCROLL_PX = 600;
const MAX_TEXT_CHARS = 10_000;
const MAX_KEY_CHARS = 64;

/* Element ids are JSON integers. A string such as "7" is refused rather than
   read as 7, so an id the agent's gate never classified can't slip through. */
function elementId(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function point(end: Record<string, unknown>): Parsed<PointTarget> | null {
  if (end.x === undefined && end.y === undefined) return null;
  const { x, y } = end;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
    return refuse('x and y must both be numbers');
  }
  if (x < 0 || y < 0) return refuse('x and y must not be negative');
  return ok({ x, y });
}

/* A point wins over an element when a step names both, as on the web. */
function target(end: Record<string, unknown>, what: string): Parsed<StepTarget> {
  const at = point(end);
  if (at) return at;
  const element = elementId(end.element);
  if (element === null) return refuse(`${what} needs a positive integer "element" or "x" and "y"`);
  return ok({ element });
}

/** An http or https address, or null. The LAN is allowed: reaching it is a
    main reason to browse from the person's own machine. */
export function navigableUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 8192) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return parsed.href;
}

function parseStep(body: Record<string, unknown>): Parsed<Step> {
  const action = body.action;
  if (typeof action !== 'string' || !(STEP_ACTIONS as readonly string[]).includes(action)) {
    return refuse(`unknown action ${typeof action === 'string' ? JSON.stringify(action) : `of type ${typeof action}`}; expected one of ${STEP_ACTIONS.join(', ')}`);
  }
  if (body.focused !== undefined && action !== 'type') return refuse('focused goes only on a type step');
  switch (action as StepAction) {
    case 'click': {
      const at = target(body, 'click');
      if (!at.ok) return at;
      const button = body.button ?? 'left';
      if (!BUTTONS.includes(button as MouseButton)) return refuse(`button must be one of ${BUTTONS.join(', ')}`);
      const clicks = body.clicks ?? 1;
      if (clicks !== 1 && clicks !== 2 && clicks !== 3) return refuse('clicks must be 1, 2 or 3');
      return ok({ action: 'click', target: at.value, button: button as MouseButton, clicks });
    }
    case 'type': {
      if (typeof body.text !== 'string') return refuse('type needs a string "text"');
      if (body.text.length > MAX_TEXT_CHARS) return refuse(`type text is longer than ${MAX_TEXT_CHARS} characters`);
      const submit = body.submit === true;
      if (body.focused === undefined) {
        const element = elementId(body.element);
        if (element === null) return refuse('type needs a positive integer "element", or "focused": true to type where the focus is');
        return ok({ action: 'type', element, text: body.text, clear: body.clear !== false, submit });
      }
      if (body.focused !== true) return refuse('focused, when a type step sends it, is true');
      if (body.element !== undefined || body.x !== undefined || body.y !== undefined) {
        return refuse('a type with focused true types where the focus is, so it names no element or point');
      }
      if (body.clear !== undefined && body.clear !== false) return refuse('a type with focused true types at the caret and clears nothing');
      return ok({ action: 'type', focused: true, text: body.text, submit });
    }
    case 'press': {
      if (typeof body.key !== 'string' || !body.key || body.key.length > MAX_KEY_CHARS) {
        return refuse('press needs a non-empty "key"');
      }
      if (body.element === undefined) return ok({ action: 'press', key: body.key });
      const element = elementId(body.element);
      if (element === null) return refuse('press needs a positive integer "element" when it names one');
      return ok({ action: 'press', key: body.key, element });
    }
    case 'select': {
      const element = elementId(body.element);
      if (element === null) return refuse('select needs a positive integer "element"');
      const values = Array.isArray(body.value) ? body.value : [body.value];
      if (!values.length || values.some((v) => typeof v !== 'string')) {
        return refuse('select needs "value" as a string or an array of strings');
      }
      return ok({ action: 'select', element, values: values as string[] });
    }
    case 'scroll': {
      const direction = body.direction ?? 'down';
      if (!SCROLL_DIRECTIONS.includes(direction as ScrollDirection)) {
        return refuse(`scroll direction must be one of ${SCROLL_DIRECTIONS.join(', ')}`);
      }
      const amount = body.amount ?? DEFAULT_SCROLL_PX;
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
        return refuse('scroll amount must be a positive number of pixels');
      }
      const step = { action: 'scroll' as const, direction: direction as ScrollDirection, amount: Math.min(amount, 20_000) };
      if (body.element === undefined) return ok(step);
      const element = elementId(body.element);
      if (element === null) return refuse('scroll needs a positive integer "element" when it names one');
      return ok({ ...step, element });
    }
    case 'hover': {
      const at = target(body, 'hover');
      return at.ok ? ok({ action: 'hover', target: at.value }) : at;
    }
    case 'drag': {
      if (!isRecord(body.from) || !isRecord(body.to)) {
        return refuse('drag needs "from" and "to" as {"element": n} or {"x": …, "y": …}');
      }
      const from = target(body.from, 'drag from');
      if (!from.ok) return from;
      const to = target(body.to, 'drag to');
      if (!to.ok) return to;
      return ok({ action: 'drag', from: from.value, to: to.value });
    }
    case 'wait': {
      const ms = body.ms ?? 1000;
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return refuse('wait needs a non-negative "ms"');
      return ok({ action: 'wait', ms: Math.min(ms, MAX_WAIT_MS) });
    }
    case 'navigate': {
      const url = navigableUrl(body.url);
      if (!url) return refuse('navigate needs an http or https "url"');
      return ok({ action: 'navigate', url });
    }
    case 'back':
    case 'forward':
    case 'reload':
      return ok({ action } as Step);
  }
}

export function parseStepRequest(body: unknown): Parsed<StepRequest> {
  if (!isRecord(body)) return refuse('body must be a JSON object');
  const coords = body.coords ?? 'page';
  if (coords !== 'page' && coords !== 'screenshot') return refuse('coords must be "page" or "screenshot"');
  const step = parseStep(body);
  if (!step.ok) return step;
  return ok({ step: step.value, coords, includePage: body.include_page === true, intoFrame: body.into_frame === true });
}

/** POST /sessions. */
export interface OpenSessionRequest {
  sessionId: string;
  url: string | null;
}

export function parseOpenSession(body: unknown): Parsed<OpenSessionRequest> {
  if (!isRecord(body)) return refuse('body must be a JSON object');
  if (typeof body.session_id !== 'string' || !SESSION_ID_PATTERN.test(body.session_id)) {
    return refuse('session_id must match [A-Za-z0-9_-]{1,64}');
  }
  if (body.url === undefined || body.url === null || body.url === '') return ok({ sessionId: body.session_id, url: null });
  const url = navigableUrl(body.url);
  if (!url) return refuse('url must be an http or https address');
  return ok({ sessionId: body.session_id, url });
}

/** POST /sessions/{id}/control. The API only hands the browser to the person;
    `person_only` marks the take-back the API refuses. */
export type ControlRequest = { holder: 'human'; reason: string; waitFor?: WaitFor };

/** What a hand-over waits for, so the browser comes back by itself once the
    person did it: a checkbox, radio or switch checked, a field filled (its
    value never read out), or the page changed. */
export type WaitFor =
  | { element: number; state: 'checked' | 'filled' }
  | { page: 'changes' };

export function parseWaitFor(value: unknown): WaitFor | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value).sort().join(',');
  if (keys === 'page') return value.page === 'changes' ? { page: 'changes' } : null;
  if (keys !== 'element,state') return null;
  const { element, state } = value;
  if (typeof element !== 'number' || !Number.isInteger(element) || element < 0) return null;
  if (state !== 'checked' && state !== 'filled') return null;
  return { element, state };
}

export function parseControlRequest(body: unknown): Parsed<ControlRequest> & { personOnly?: true } {
  if (!isRecord(body)) return refuse('body must be a JSON object');
  if (body.holder === 'agent') return { ok: false, message: 'only the person hands the browser back', personOnly: true };
  if (body.holder !== 'human') return refuse('holder must be "human"');
  const reason = body.reason ?? '';
  if (typeof reason !== 'string' || reason.length > MAX_CONTROL_REASON) {
    return refuse(`reason must be a string of at most ${MAX_CONTROL_REASON} characters`);
  }
  if (body.wait_for === undefined || body.wait_for === null) return ok({ holder: 'human', reason });
  const waitFor = parseWaitFor(body.wait_for);
  if (!waitFor) return refuse('wait_for must be {"element": <id>, "state": "checked" | "filled"} or {"page": "changes"}');
  return ok({ holder: 'human', reason, waitFor });
}

/** POST /sessions/{id}/tabs. */
export function parseNewTab(body: unknown): Parsed<{ url: string | null }> {
  if (body === undefined || body === null) return ok({ url: null });
  if (!isRecord(body)) return refuse('body must be a JSON object');
  if (body.url === undefined || body.url === null || body.url === '') return ok({ url: null });
  const url = navigableUrl(body.url);
  return url ? ok({ url }) : refuse('url must be an http or https address');
}

const SITE_PATTERN = /^[a-z0-9.-]{1,253}$/;

/** POST /sessions/{id}/sites. */
export function parseNoteSite(body: unknown): Parsed<{ site: string; accountHint: string }> {
  if (!isRecord(body)) return refuse('body must be a JSON object');
  const site = typeof body.site === 'string' ? body.site.trim().toLowerCase() : '';
  if (!SITE_PATTERN.test(site) || !site.includes('.')) return refuse('site must be a host name such as example.com');
  const hint = body.account_hint ?? '';
  if (typeof hint !== 'string' || hint.length > 200) return refuse('account_hint must be a string of at most 200 characters');
  return ok({ site, accountHint: hint.trim() });
}

/** POST /saved-tabs. */
export interface SaveTabRequest {
  project: string;
  name: string;
  url: string;
  notes: string;
}

export function parseSaveTab(body: unknown): Parsed<SaveTabRequest> {
  if (!isRecord(body)) return refuse('body must be a JSON object');
  if (typeof body.project !== 'string' || !PROJECT_PATTERN.test(body.project)) {
    return refuse('project must match [A-Za-z0-9_-]{1,64}');
  }
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 200) return refuse('name must be 1 to 200 characters');
  const url = navigableUrl(body.url);
  if (!url) return refuse('url must be an http or https address');
  const notes = body.notes ?? '';
  if (typeof notes !== 'string' || notes.length > 2000) return refuse('notes must be a string of at most 2000 characters');
  return ok({ project: body.project, name, url, notes });
}

// ---- IPC between main and the pane ----------------------------------------

/** The pane's stage, in the renderer's CSS pixels. */
export interface StageBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MAX_STAGE_PX = 16_384;

export function parseStageBounds(value: unknown): StageBounds | null {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  const numbers = [x, y, width, height];
  if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= MAX_STAGE_PX)) return null;
  return { x: x as number, y: y as number, width: width as number, height: height as number };
}

/** `waiting`: a download that started while the agent held the browser, paused
    until the person saves it or not in the pane. */
export type BrowserDownloadState = 'waiting' | 'progressing' | 'completed' | 'cancelled' | 'interrupted';

export interface BrowserDownload {
  id: string;
  name: string;
  /** The account's folder inside the OS Downloads folder, where it lands. */
  folder: string;
  state: BrowserDownloadState;
}

/** What the pane shows for one task's browser. Main sends it on every change,
    and once with `open` false when the task's browser closes. */
export interface BrowserViewState {
  sessionId: string;
  open: boolean;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  tabs: Tab[];
  control: Control;
  /** The person holds it for a hand-over that comes back by itself once
      they did what it waits for (ControlRequest.waitFor). */
  watching?: boolean;
  /** A site asked for a username and password (HTTP authentication). */
  login: { host: string } | null;
  downloads: BrowserDownload[];
}

export interface BrowserLoginAnswer {
  username: string;
  password: string;
}

export function parseLoginAnswer(value: unknown): BrowserLoginAnswer | null {
  if (!isRecord(value)) return null;
  const { username, password } = value;
  if (typeof username !== 'string' || typeof password !== 'string') return null;
  if (username.length > 1024 || password.length > 1024) return null;
  return { username, password };
}

/** Main's answer to bounds the pane sends. */
export interface PaneDrawAnswer {
  /** Whether main draws the shown task's view at those bounds. False for the
      empty rectangle, for bounds under the floor (MIN_VIEW_PX in
      src/main/browser-sessions.ts, after the UI zoom), and when no task is
      shown. */
  drawn: boolean;
}

/** Main's answer to the pane's show. */
export interface PaneShowAnswer extends PaneDrawAnswer {
  /** Whether the task's browser is open. A task with none is not shown, so
      `drawn` is false too. */
  exists: boolean;
}

/** The in-app browser's preload surface (antontron.browser). */
export interface InAppBrowserBridge {
  /** This UI shows the in-app browser; main registers it with the local server only after this. */
  ready(): Promise<void>;
  /** The pane shows a task's browser on its stage. A pane that opens while an
      overlay is open or the sign-in form shows sends the empty rectangle
      {x: 0, y: 0, width: 0, height: 0}; any other stage goes as measured.
      Main keeps the task shown but draws nothing for the empty rectangle, and
      it does the same for any bounds under its floor (MIN_VIEW_PX in
      src/main/browser-sessions.ts, 200 DIP in either direction), so a stage
      with no area, measured, parks the view too. Main answers whether it
      draws, since only main knows the UI zoom the floor applies after. A
      shown task, covered or not, is never closed for being idle or to make
      room under the live-task cap. */
  show(sessionId: string, bounds: StageBounds): Promise<PaneShowAnswer>;
  /** The pane stops showing the task: the pane closed, the task changed, or
      the task closed. Covering the pane is not a hide; it is an empty
      rectangle through setBounds. */
  hide(): Promise<void>;
  /** The stage's new bounds. While an overlay is open or the sign-in form
      shows, the pane sends the empty rectangle; otherwise it sends the stage
      as measured. For the empty rectangle, or any bounds under the floor,
      main parks the view at the last bounds big enough to draw in, with the
      task still shown. Bounds big enough show it there again. Main answers
      whether it draws. */
  setBounds(bounds: StageBounds): Promise<PaneDrawAnswer>;
  /** The person opens an address in a task's browser, typed in the pane: a
      new session at it, or the session's active tab goes there. No agent is
      involved. A null address opens the task's browser on a blank tab, and
      leaves one already open as it is. */
  open(sessionId: string, url: string | null): Promise<void>;
  back(sessionId: string): Promise<void>;
  forward(sessionId: string): Promise<void>;
  reload(sessionId: string): Promise<void>;
  activateTab(sessionId: string, tabId: string): Promise<void>;
  takeOver(sessionId: string): Promise<void>;
  handBack(sessionId: string): Promise<void>;
  /** null cancels the sign-in prompt. */
  answerLogin(sessionId: string, answer: BrowserLoginAnswer | null): Promise<void>;
  /** The person's answer to a download that waits for it: save it, or not. */
  answerDownload(sessionId: string, downloadId: string, save: boolean): Promise<void>;
  /** Sign out of all sites: clears the browser's cookies, storage and cache, and closes every task's tabs. */
  clearData(): Promise<{ ok: boolean }>;
  onState(cb: (state: BrowserViewState) => void): () => void;
}
