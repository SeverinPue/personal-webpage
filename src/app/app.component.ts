import { Component, OnInit } from '@angular/core';
import { BUILD_INFO } from '../environments/build-info';

@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss']
})
export class AppComponent implements OnInit {
  title = 'personal-webpage';

  ngOnInit(): void {
    const el = document.getElementById('site-build-info');
    if (el) {
      el.textContent = BUILD_INFO.displayFull;
    }

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }
}
