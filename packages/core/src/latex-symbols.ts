/** The LaTeX commands that are one Unicode character, `name character` pairs: for the formulas of the notes and for the check of quotes. */
export const latexTable = (s: string): Map<string, string> => {
  const w = s.split(' ');
  return new Map(Array.from({ length: w.length / 2 }, (_, i) => [w[2 * i]!, w[2 * i + 1]!]));
};

export const LATEX_LETTERS = /* @__PURE__ */ latexTable('alpha α beta β gamma γ delta δ epsilon ϵ varepsilon ε zeta ζ eta η theta θ vartheta ϑ iota ι kappa κ lambda λ mu μ nu ν xi ξ pi π varpi ϖ rho ρ varrho ϱ sigma σ varsigma ς tau τ upsilon υ phi ϕ varphi φ chi χ psi ψ omega ω Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Upsilon Υ Phi Φ Psi Ψ Omega Ω infty ∞ partial ∂ nabla ∇ hbar ℏ ell ℓ Re ℜ Im ℑ aleph ℵ emptyset ∅ varnothing ∅ angle ∠ top ⊤ bot ⊥ forall ∀ exists ∃ neg ¬ prime ′');
export const LATEX_OPERATORS = /* @__PURE__ */ latexTable('cdot ⋅ times × div ÷ pm ± mp ∓ leq ≤ le ≤ geq ≥ ge ≥ neq ≠ ne ≠ approx ≈ equiv ≡ sim ∼ simeq ≃ cong ≅ propto ∝ to → rightarrow → leftarrow ← Rightarrow ⇒ Leftarrow ⇐ leftrightarrow ↔ Leftrightarrow ⇔ mapsto ↦ implies ⟹ iff ⟺ in ∈ notin ∉ ni ∋ subset ⊂ subseteq ⊆ supset ⊃ supseteq ⊇ cup ∪ cap ∩ setminus ∖ ldots … dots … cdots ⋯ vdots ⋮ ll ≪ gg ≫ perp ⊥ parallel ∥ circ ∘ bullet ∙ otimes ⊗ oplus ⊕ star ⋆ ast ∗ wedge ∧ land ∧ vee ∨ lor ∨ vdash ⊢ langle ⟨ rangle ⟩ lbrace { rbrace } lfloor ⌊ rfloor ⌋ lceil ⌈ rceil ⌉ lvert | rvert | mid ∣ colon : uparrow ↑ downarrow ↓ prec ≺ succ ≻ nabla ∇');
