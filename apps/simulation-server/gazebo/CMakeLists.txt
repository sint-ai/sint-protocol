cmake_minimum_required(VERSION 3.22)
project(sint_gazebo LANGUAGES CXX)
find_package(gz-sim8 REQUIRED)
add_executable(sint-gazebo worker.cc)
target_compile_features(sint-gazebo PRIVATE cxx_std_17)
target_link_libraries(sint-gazebo PRIVATE gz-sim8::gz-sim8)

enable_testing()
find_program(NODE_EXECUTABLE node REQUIRED)
add_test(NAME gazebo-bench COMMAND ${CMAKE_COMMAND} -E env
  "SINT_GAZEBO_BINARY=$<TARGET_FILE:sint-gazebo>"
  ${NODE_EXECUTABLE} --test ${CMAKE_CURRENT_SOURCE_DIR}/bench.integration.mjs)
set_tests_properties(gazebo-bench PROPERTIES TIMEOUT 260)
