// Decorative ink only. The schematic paths are original strokes, independent
// of the project, sample files, plugin and any workbench calculation.
function Glassware() {
  return (
    <svg className="paper-nw" viewBox="0 0 236 284">
      <g transform="translate(3 30)">
        <path d="M19 7v19L3 67Q-1 80 10 80H45Q55 80 51 68L35 26V7Z" fill="var(--paper-glass)" />
        <path
          d="M11 51q8-4 18 0t14-1l6 19q3 8-5 8H11q-8 0-5-9Z"
          fill="var(--paper-wash)"
          strokeWidth=".85"
        />
        <path d="m15 43-9 24q-3 10 5 10M22 10v16L12 52M30 18h5m-3 4h3m-5 4h5m-2 4h4m-6 5h8" />
        <ellipse cx="27" cy="7" rx="12" ry="3.6" />
        <ellipse cx="27" cy="6" rx="8" ry="1.65" />
        <path d="m15 7 1 3q9 4 22 0l1-3M9 70q0 4 4 4h4" opacity=".7" />
      </g>
      <g transform="translate(64 2)">
        <path d="M34 80v10a28 28 0 1 0 13 0v-10" fill="var(--paper-glass)" />
        <path d="M18 107q11-5 23 0t22 0a24 24 0 1 1-45 0Z" fill="var(--paper-wash)" />
        <path d="M36 84v9q-16 6-18 22M40 90v5M24 128q8 11 23 10M23 113l-1 5" opacity=".8" />
        <path d="m55 93 11-17 8 5-12 18-9-5M65 76l3-3 8 5-2 4Z" />
        <path d="M34 77 32 71V24l4-6V6h9v12l4 6v46l-3 7" fill="var(--paper-glass)" />
        <ellipse cx="40.5" cy="6" rx="7.2" ry="2.25" />
        <path d="M38 9v12q-4 5 0 11t0 11 0 11 0 11l1 9M43 9v12q-4 5 0 11t0 11 0 11 0 11v9M49 27l11 5-2 5-9-4M32 65l-11 4 1 4 10-3" />
        <path d="M31 74h18v6q-10 3-18 0Zm2 3h14m-13 5h13" />
      </g>
      <g transform="translate(146 24)" className="bond">
        <path d="m11 43 25-14 25 14M34 30V10m5 20V10" />
        <text x="0" y="50">
          R
        </text>
        <text x="31" y="6">
          O
        </text>
        <text x="64" y="51">
          OH
        </text>
      </g>
      <g transform="translate(2 163)" className="equation">
        <text>R–COOH</text>
        <path d="M30 6v17m-4-5 4 5 4-5" />
        <text x="43" y="20" className="reagent">
          SOCl₂
        </text>
        <text y="41">R–COCl</text>
        <path d="M30 47v17m-4-5 4 5 4-5" />
        <text x="43" y="61" className="reagent">
          H₂, Pd/BaSO₄
        </text>
        <text y="82">R–CHO</text>
      </g>
    </svg>
  )
}
function Optics() {
  return (
    <svg viewBox="0 0 268 204" className="paper-ne">
      <g transform="translate(5 8)">
        <path d="M4 9q30-11 51-2l-3 6v54q-21 8-43 0L8 16Z" fill="var(--paper-glass)" />
        <path
          d="M8 9q39 9 47-2M11 15l1 47q0 6 15 6M12 32q16 4 37-1v33q-17 6-37 0Z"
          fill="var(--paper-wash)"
        />
        <ellipse cx="30.5" cy="32" rx="18.6" ry="3" />
        <path d="M36 20h12m-6 5h6m-7 5h7m-12 5h12m-6 5h6m-7 5h7m-12 5h12m-6 5h6m-6 5h6M15 19v39" />
      </g>
      <g transform="translate(127 7) rotate(42)">
        <path d="M-5 21v-9C-5 0 7 0 7 12v9Z" fill="var(--paper-wash)" />
        <rect x="-8" width="18" y="21" height="6" rx="1" />
        <path d="M-4 27v49l4 14h2l4-14V27ZM-1 28v47l2 6m5-46h-4m4 6h-3m3 7h-4m4 6h-3m3 7h-4m4 6h-3" />
      </g>
      <path d="M67 87q6 11 0 11t0-11Z" fill="var(--paper-wash)" />
      <g transform="translate(144 18)">
        <path d="m0 41 108 17v-4L0 77Z" stroke="none" fill="var(--paper-wash)" />
        <path d="M1 83 109 25M0 52l110 4m-5-4 5 4-6 4" opacity=".8" />
        <path d="M39 27l17-8 17 8v53l-17 9-17-9Z" fill="var(--paper-glass)" />
        <path
          d="m39 27 17 9 17-9M56 36v53M42 46l14 6 14-6v31l-14 8-14-8Z"
          fill="var(--paper-wash)"
        />
        <path d="M47 25v-8h18v8l-9 5Z" />
        <path d="m42 7 14-6 14 6v7L56 21l-14-7Z" fill="var(--paper-glass)" />
        <path d="m42 7 14 7 14-7M56 14v7M45 36v39m22-40v40" />
      </g>
      <g className="bond" transform="translate(135 141)">
        <path d="m33 33 25-14 25 14M55 20V0m6 20V0" />
        <text x="0" y="41">
          H₃C
        </text>
        <text x="85" y="41">
          CH₃
        </text>
        <text x="52" y="-4">
          O
        </text>
      </g>
    </svg>
  )
}
function Ring({ acid = false }: { acid?: boolean }) {
  return (
    <g className="bond">
      <path d="m0-29 25 14.5v29L0 29l-25-14.5v-29Z M-19-11 0-22M19-11v22M0 22l-19-11" />
      {acid ? (
        <>
          <path d="m0-29 26-15 19 11M23-43v-21m6 21v-21" />
          <text x="20" y="-68">
            O
          </text>
          <text x="47" y="-26">
            OH
          </text>
        </>
      ) : (
        <>
          <path d="m0-29-18-11" />
          <text x="-54" y="-39">
            H₃C
          </text>
        </>
      )}
    </g>
  )
}
export function LabPaper() {
  return (
    <div className="lab-paper" aria-hidden="true">
      <Glassware />
      <Optics />
      <svg viewBox="0 0 330 174" className="paper-sw">
        <g transform="translate(46 96)">
          <Ring acid />
        </g>
        <path d="M4 157Q24 157 31 154C40 148 43 156 58 157S76 149 82 154 89 157 100 157Q108 157 111 151C117 141 120 157 128 157H145C162 157 158 83 166 83S171 157 187 157Q193 157 197 149C203 133 209 148 213 152S223 157 226 143 233 128 238 144 245 157 254 157Q264 157 268 146C274 133 277 157 286 157H320" />
      </svg>
      <svg viewBox="0 0 330 174" className="paper-se">
        <text x="229" y="24" className="equation">
          A = εbc
        </text>
        <text x="242" y="63" className="equation">
          ν̃ cm⁻¹
        </text>
        <g transform="translate(276 123)">
          <Ring />
        </g>
        <path d="M4 158Q16 158 21 155C38 143 44 157 55 157Q67 157 72 154C81 148 81 116 88 116S94 157 105 157Q113 157 115 155C124 147 123 138 130 142S138 157 145 157C156 157 154 80 162 80S171 156 179 157 182 142 189 142 193 158 212 157" />
      </svg>
    </div>
  )
}
