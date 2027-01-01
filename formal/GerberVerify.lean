import GerberVerify.Stackup
import GerberVerify.Security
import GerberVerify.IndexGeometry
import GerberVerify.Cpl
import GerberVerify.Excellon
import GerberVerify.AnalysisAndExport

-- Axiom audit: verify every critical theorem depends only on standard Lean axioms (no sorryAx).
#print axioms GerberVerify.Stackup.zTop_strict_order
#print axioms GerberVerify.Stackup.zBottom_mirror
#print axioms GerberVerify.Stackup.top_bottom_rank_duality
#print axioms GerberVerify.Stackup.top_rank_matches_descending_z
#print axioms GerberVerify.Stackup.bottom_rank_matches_descending_z
#print axioms GerberVerify.Stackup.setVisible_all_off_hides_all
#print axioms GerberVerify.Stackup.setVisible_drill_off_hides_holed

#print axioms GerberVerify.Security.send_never_leaks_file_to_wildcard
#print axioms GerberVerify.Security.resolveParentOrigin_safe_protocol
#print axioms GerberVerify.Security.handlePath_rejects_traversal
#print axioms GerberVerify.Security.handlePath_empty_is_index
#print axioms GerberVerify.Security.double_encoded_dotdot_no_traversal
#print axioms GerberVerify.Security.hexVal_roundtrip_digit

#print axioms GerberVerify.IndexGeometry.slots_power_of_two
#print axioms GerberVerify.IndexGeometry.probing_always_has_empty_slot
#print axioms GerberVerify.IndexGeometry.uint16_no_primitive_restart

#print axioms GerberVerify.Cpl.clampDim_bounds
#print axioms GerberVerify.Cpl.clampDim_idempotent
#print axioms GerberVerify.Cpl.dedupeCpl_nodup_keys
#print axioms GerberVerify.Cpl.dedupeCpl_idempotent
#print axioms GerberVerify.Cpl.buggy_robot_cpl_misclassified
#print axioms GerberVerify.Cpl.buggy_mils_header_vs_cell_mismatch
#print axioms GerberVerify.Cpl.fixed_mils_header_matches_cell

#print axioms GerberVerify.Excellon.fixed_width_invariant_to_mode
#print axioms GerberVerify.Excellon.buggy_kicad_tz_100x_error
#print axioms GerberVerify.Excellon.fixed_kicad_tz_matches_spec
#print axioms GerberVerify.Excellon.buggy_slot_only_misses_min_drill

#print axioms GerberVerify.AnalysisAndExport.fixNumberedSides_complete
#print axioms GerberVerify.AnalysisAndExport.buggy_allegro_dup_no_bottom
#print axioms GerberVerify.AnalysisAndExport.fixed_allegro_dup_stays_inner
#print axioms GerberVerify.AnalysisAndExport.exportPng_clamped_le_max
#print axioms GerberVerify.AnalysisAndExport.buggy_exportPng_negative_unscaled
#print axioms GerberVerify.AnalysisAndExport.metrics_copper_le_layers
#print axioms GerberVerify.AnalysisAndExport.metrics_outline_independent_of_enabled
