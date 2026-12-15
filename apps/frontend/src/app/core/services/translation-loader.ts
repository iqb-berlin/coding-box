import { HttpClient } from '@angular/common/http';
import { TranslateLoader } from '@ngx-translate/core';
import { Observable, from, map } from 'rxjs';
import {
  NGX_CODING_COMPONENTS_DE_TRANSLATIONS,
  mergeTranslations,
  selectTranslationsForLanguage,
  TranslationMap
} from '@iqb/ngx-coding-components/translations';

const componentTranslations = { de: NGX_CODING_COMPONENTS_DE_TRANSLATIONS };

export class ApplicationTranslateLoader implements TranslateLoader {
  constructor(private http: HttpClient) {}

  getTranslation(lang: string): Observable<TranslationMap> {
    // Angular emits a separate, content-hashed chunk. Editing de.json changes
    // its URL even when the package version stays unchanged across deployments.
    const catalog: Observable<TranslationMap> = lang === 'de' ?
      from(import('../../../assets/i18n/de.json')).pipe(map(module => module.default)) :
      this.http.get<TranslationMap>(`./assets/i18n/${lang}.json`);
    return catalog.pipe(map(applicationTranslations => mergeTranslations(
      selectTranslationsForLanguage(lang, componentTranslations),
      applicationTranslations
    )));
  }
}
