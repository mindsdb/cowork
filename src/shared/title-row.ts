/** The page's title row on screen now, which the window buttons that Linux
    draws over the page fit. The page reports it to desktop main. */
export interface TitleRow {
  readonly theme: 'light' | 'dark';
  /** In the page's own pixels, before zoom. */
  readonly height: number;
}
