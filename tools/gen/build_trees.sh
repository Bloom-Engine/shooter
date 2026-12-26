#!/bin/zsh
# Rebuild the three forest trees, the far tree-line card and the three scanned plant cards from
# their Poly Haven sources (CC0). The exact recipe; about ten minutes, most of it Blender.
#
#   tools/gen/build_trees.sh            everything
#   tools/gen/build_trees.sh trees      only the trees and the far card
#   tools/gen/build_trees.sh plants     only the plant cards
#
# After the trees: copy the three "CANOPY" lines into CANOPY_* in src/camera.ts and the
# "TRUNK r" numbers into TREE_TRUNK_R in src/main.ts, and run tools/gen/compress_assets.sh
# prop_tree prop_tree2 prop_tree3 (release bundles ship the compressed copies).
set -e
ROOT=${0:A:h:h:h}
cd $ROOT
P=tools/.cache/polyhaven
W=tools/.cache/tree_work
what=${1:-all}
python3 tools/gen/fetch_polyhaven.py tree_small_02 island_tree_02 --trunk-4k
python3 tools/gen/fetch_polyhaven.py grass_medium_01 shrub_03
tree() { blender -b -P tools/blender/tree_from_scan.py -- "$@" --work $W 2>&1 | grep -E '^(LEAN|TREE|CANOPY|TRUNK|Traceback|  File|[A-Za-z]*Error)' }
card() { blender -b -P tools/blender/plant_card.py -- "$@" 2>&1 | grep -E '^(CARD|COVERAGE|Traceback|  File|[A-Za-z]*Error)' }
if [[ $what == all || $what == trees ]]; then
  # An upright broadleaf, a low many-stemmed tree, and the broadleaf again, taller. Many small cards
  # (2026-12: they were fewer and 1.6 times larger than the leaves they show, which read as painted).
  # Then tree_airy.py opens the gaps between the leaves and darkens the inside of each crown.
  mkdir -p $W/raw
  tree $P/tree_small_02/tree_small_02_2k.gltf $W/raw/prop_tree.glb --scale 1.9 --tile 0.30 --card 0.35 --thick 0.14 \
       --cards 1300 --across 0.35 --under 0.30 --trunk-tris 6000 --branch-tris 9000 --wood 0.62 --sink 0.03
  tree $P/island_tree_02/island_tree_02_2k.gltf $W/raw/prop_tree2.glb --scale 1.9 --tile 0.40 --card 0.42 --thick 0.16 \
       --cards 1100 --across 0.35 --under 0.30 --trunk-tris 7000 --branch-tris 8000 --sink 0.24 --wood 0.40 --wood-tint 1.0,0.86,0.70
  tree $P/tree_small_02/tree_small_02_2k.gltf $W/raw/prop_tree3.glb --scale 2.25 --tile 0.30 --card 0.35 --thick 0.14 \
       --cards 1500 --across 0.35 --under 0.30 --seed 7 --trunk-tris 6000 --branch-tris 9000 --wood 0.62 --sink 0.03
  python3 tools/gen/tree_airy.py $W/raw/prop_tree.glb  assets/models/prop_tree.glb --gap 5 --deep 1.9 --thin 0.4 --shag 0.4
  python3 tools/gen/tree_airy.py $W/raw/prop_tree2.glb assets/models/prop_tree2.glb --gap 0.8 --deep 1.4 --sky 1.6 --twigs 1 --thin 0.3 --shag 0.35
  python3 tools/gen/tree_airy.py $W/raw/prop_tree3.glb assets/models/prop_tree3.glb --gap 5 --deep 1.9 --thin 0.4 --shag 0.4
  # The two broadleaves' leaf pictures become twigs of single scanned leaves (tree 2 has leaf shapes already).
  for t in "prop_tree 1" "prop_tree3 5"; do
    n=${t% *}; cp assets/models/$n.glb $W/raw/$n.airy.glb
    python3 tools/gen/leaf_sprays.py $W/raw/$n.airy.glb assets/models/$n.glb --side 9 --more 1.35 --seed ${t#* }
  done
  # The photographic look's far tree line: four trees in one picture, from art/source/far_trees. The two
  # broadleaves are pictures of the models just built.
  far() { blender -b --factory-startup -P tools/blender/tree_impostor.py -- $ROOT/assets/models/$1.glb $ROOT/art/source/far_trees/$2.png --albedo ${@:3} >/dev/null }
  far prop_tree arena_tree_a
  far prop_tree3 arena_tree_b --turn 100
  python3 tools/gen/far_trees.py
  # The far tree-line card: the SOURCE tree (every leaf), side on, its own colours with a deep
  # ambient-occlusion shade. (tools/blender/tree_impostor.py rendered the game model before.)
  card $P/tree_small_02/tree_small_02_2k.gltf assets/textures/flora_tree.png --pick tree_small_02 --ao 0.9 --ao-min 0.22
fi
if [[ $what == all || $what == plants ]]; then
  GA=$P/grass_medium_01/textures/grass_medium_01_alpha_2k.png
  card $P/grass_medium_01/grass_medium_01_2k.gltf assets/textures/flora_grass.png \
       --pick large_a,mid_a,large_c,large_b --gap -0.07 --alpha $GA
  card $P/grass_medium_01/grass_medium_01_2k.gltf assets/textures/flora_tallgrass.png \
       --pick tall_a,mid_c,tall_c,tall_b,mid_b --gap -0.06 --alpha $GA
  card $P/shrub_03/shrub_03_2k.gltf assets/textures/flora_herb.png \
       --pick shrub_03_a,shrub_03_b --gap -0.02 --alpha $P/shrub_03/textures/shrub_03_alpha_2k.png
fi
if [[ $what == all || $what == plants ]]; then
  # The fern, the bush (rows of sprigs on the shrub mesh's cards) and the twiggy weed.
  python3 tools/gen/fetch_polyhaven.py fern_02 shrub_04 shrub_02
  card $P/fern_02/fern_02_2k.gltf assets/textures/flora_fern.png --pick fern_02_b --alpha $P/fern_02/textures/fern_02_alpha_2k.png
  card $P/shrub_04/shrub_04_2k.gltf assets/textures/flora_shrub.png --pick shrub_04 --alpha $P/shrub_04/textures/shrub_04_alpha_2k.png
  card $P/shrub_02/shrub_02_2k.gltf assets/textures/flora_weed.png --pick shrub_02_b --alpha $P/shrub_02/textures/shrub_02_alpha_2k.png
fi
if [[ $what == all || $what == plants ]]; then
  # Scanned flowers, and fallen branches seen from above (laid flat on the ground).
  python3 tools/gen/fetch_polyhaven.py flower_ursinia dry_branches_medium_01
  card $P/flower_ursinia/flower_ursinia_2k.gltf assets/textures/flora_flower.png --pick ursinia_a,ursinia_b,ursinia_c --gap -0.03 \
       --alpha $P/flower_ursinia/textures/flower_ursinia_alpha_2k.png
  card $P/dry_branches_medium_01/dry_branches_medium_01_2k.gltf assets/textures/flora_litter.png \
       --pick medium_01_a,medium_01_b,medium_01_c --gap 0.05 --top
fi
